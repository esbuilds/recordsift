// Domain services shared by the HTTP API and the MCP server. Every function is deterministic and read-only
// unless its name says otherwise (setPlaceCoordinates, indexNameCodes).
import type { Db } from './db.ts';
import { norm, tx } from './db.ts';
import { PHONETIC_VERSION, phoneticCodes } from './phonetic.ts';
import { sortYear } from './dates.ts';
import { hasDatedBirth, hasDeath, possiblyLiving, type LifeEvent } from '../shared/living.ts';
import type {
  Citation, DatasetInfo, Event, FamilyDoc, ParentLink, ParsedDate, Pedigree, PersonDoc, PersonRef, PlaceDoc, SourceDoc,
} from '../shared/types.ts';

export class ServiceError extends Error {
  code: 'not_found' | 'invalid' | 'limit';
  constructor(code: 'not_found' | 'invalid' | 'limit', message: string) { super(message); this.code = code; }
}

export const BOUNDS = { maxResults: 100, maxGraphNodes: 400, maxGraphDepth: 8, maxRelationshipDepth: 30, maxPaths: 10, maxFindings: 500 };

const j = <T>(s: unknown): T | null => (typeof s === 'string' ? (JSON.parse(s) as T) : null);

// ---------- dataset index (cached per process, keyed on import timestamp so other processes' imports invalidate it)
interface Index {
  stamp: string;
  parentsOf: Map<string, ParentLink[]>;
  childrenOf: Map<string, ParentLink[]>;
  families: Map<string, FamilyDoc>;
  partnerFams: Map<string, string[]>;
  childFams: Map<string, string[]>;
}
const indexCache = new Map<string, Index>();

export function datasetInfo(db: Db, datasetId: string): DatasetInfo {
  const r = db.prepare('SELECT * FROM datasets WHERE id = ?').get(datasetId) as any;
  if (!r) throw new ServiceError('not_found', `No dataset ${datasetId}.`);
  return { id: r.id, name: r.name, kind: r.kind, fileName: r.file_name, sha256: r.sha256, importedAt: r.imported_at, summary: JSON.parse(r.summary) };
}

export function datasetOf(db: Db, personId: string): string {
  const r = db.prepare('SELECT dataset_id FROM persons WHERE id = ?').get(personId) as any;
  if (!r) throw new ServiceError('not_found', `No person ${personId}.`);
  return r.dataset_id;
}

export function index(db: Db, datasetId: string): Index {
  const stamp = (db.prepare('SELECT imported_at FROM datasets WHERE id = ?').get(datasetId) as any)?.imported_at as string | undefined;
  if (!stamp) throw new ServiceError('not_found', `No dataset ${datasetId}.`);
  const hit = indexCache.get(datasetId);
  if (hit?.stamp === stamp) return hit;
  const idx: Index = { stamp, parentsOf: new Map(), childrenOf: new Map(), families: new Map(), partnerFams: new Map(), childFams: new Map() };
  const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => (m.get(k) ?? m.set(k, []).get(k)!).push(v);
  for (const r of db.prepare('SELECT child_id, parent_id, family_id, pedigree, pedigree_raw FROM parent_links WHERE dataset_id = ?').all(datasetId) as any[]) {
    const l: ParentLink = { childId: r.child_id, parentId: r.parent_id, familyId: r.family_id, pedigree: r.pedigree, pedigreeRaw: r.pedigree_raw ?? undefined };
    push(idx.parentsOf, l.childId, l);
    push(idx.childrenOf, l.parentId, l);
  }
  for (const r of db.prepare('SELECT doc FROM families WHERE dataset_id = ?').all(datasetId) as any[]) {
    const f = JSON.parse(r.doc) as FamilyDoc;
    idx.families.set(f.id, f);
    f.partners.forEach((p) => push(idx.partnerFams, p, f.id));
    f.children.forEach((c) => push(idx.childFams, c, f.id));
  }
  indexCache.set(datasetId, idx);
  return idx;
}

// ---------- people
// `surname` is read from the stored document rather than a column, so databases written before PersonRef had it need no migration.
function rowToRef(r: any, living: Set<string>): PersonRef {
  return { id: r.id, xref: r.xref, name: r.name, surname: typeof r.surname === 'string' && r.surname ? r.surname : null, sex: r.sex, birth: j<ParsedDate>(r.birth_json), death: j<ParsedDate>(r.death_json), deathRecorded: !!r.death_recorded, possiblyLiving: living.has(r.id) };
}

export function refs(db: Db, ids: string[]): Map<string, PersonRef> {
  const out = new Map<string, PersonRef>();
  if (!ids.length) return out;
  const rows = db.prepare(`SELECT id, xref, name, sex, birth_json, death_json, json_extract(doc, '$.names[0].surname') AS surname, EXISTS (SELECT 1 FROM json_each(doc, '$.events') WHERE json_extract(value, '$.tag') IN ('DEAT', 'BURI', 'CREM')) AS death_recorded FROM persons WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...new Set(ids)])) as any[];
  const living = livingAmong(db, ids);
  for (const r of rows) out.set(r.id, rowToRef(r, living));
  return out;
}

/** The people among `ids` who may still be living. Gathers what the shared rule (src/shared/living.ts) needs and asks it. */
export function livingAmong(db: Db, ids: string[], now: Date = new Date()): Set<string> {
  const events = new Map<string, LifeEvent[]>();
  const dataset = new Map<string, string>();
  const load = (wanted: Iterable<string>) => {
    const missing = [...new Set(wanted)].filter((id) => !events.has(id));
    if (!missing.length) return;
    for (const r of db.prepare(`SELECT id, dataset_id, json_extract(doc, '$.events') AS events FROM persons WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(missing)) as any[]) {
      events.set(r.id, JSON.parse(r.events));
      dataset.set(r.id, r.dataset_id);
    }
  };
  load(ids);
  // A recorded death settles it. Everyone else needs their marriages read, and only someone with no dated birth their relatives.
  const living = new Set([...events].filter(([, own]) => !hasDeath(own)).map(([id]) => id));
  const open = [...living].map((id) => {
    const idx = index(db, dataset.get(id)!);
    const families = (idx.partnerFams.get(id) ?? []).map((f) => idx.families.get(f)!);
    if (hasDatedBirth(events.get(id)!)) return { id, families, parents: [], others: [] };
    const parents = (idx.parentsOf.get(id) ?? []).map((l) => l.parentId);
    const others = [...families.flatMap((f) => [...f.partners, ...f.children]), ...(idx.childrenOf.get(id) ?? []).map((l) => l.childId)].filter((r) => r !== id);
    return { id, families, parents, others };
  });
  load(open.flatMap((o) => [...o.parents, ...o.others]));
  const births = (people: string[]) => people.flatMap((r) => events.get(r) ?? []).filter((e) => e.tag === 'BIRT').map((e) => e.date);
  for (const o of open) {
    if (!possiblyLiving({ events: [...events.get(o.id)!, ...o.families.flatMap((f) => f.events)], parentBirths: births(o.parents), partnerAndChildBirths: births(o.others) }, now)) living.delete(o.id);
  }
  return living;
}

export function personDoc(db: Db, id: string): { doc: PersonDoc; raw: string | null; datasetId: string } {
  const r = db.prepare('SELECT doc, raw, dataset_id FROM persons WHERE id = ?').get(id) as any;
  if (!r) throw new ServiceError('not_found', `No person ${id}.`);
  return { doc: JSON.parse(r.doc), raw: r.raw, datasetId: r.dataset_id };
}

// ---------- name-variant index
// Daitch-Mokotoff codes for every word of every recorded name, one row per (code, person), so a lookup is a
// primary-key range scan. The tables are created here and not in the base schema so a database made by an
// older version keeps working: the first search with similar spellings (or indexNameCodes after an import)
// builds them. Rows go when the dataset goes (ON DELETE CASCADE), and a re-import changes the stamp, so stale
// codes are never read.
const CODE_SCHEMA = `
CREATE TABLE IF NOT EXISTS name_codes (
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE, code TEXT NOT NULL, person_id TEXT NOT NULL,
  PRIMARY KEY (dataset_id, code, person_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS name_codes_state (
  dataset_id TEXT PRIMARY KEY REFERENCES datasets(id) ON DELETE CASCADE, stamp TEXT NOT NULL, version INTEGER NOT NULL
);`;
const NAMES_SQL = `SELECT p.id AS id, json_extract(n.value, '$.full') AS full FROM persons p, json_each(p.doc, '$.names') n WHERE p.dataset_id = ?`;
const memCodes = new Map<string, { stamp: string; byCode: Map<string, string[]> }>();

function nameCodeRows(db: Db, datasetId: string): [code: string, personId: string][] {
  const out: [string, string][] = [];
  for (const r of db.prepare(NAMES_SQL).all(datasetId) as any[]) {
    if (typeof r.full !== 'string' || r.full === '(no name given)') continue;
    for (const c of phoneticCodes(r.full)) out.push([c, r.id]);
  }
  return out;
}

/**
 * Store the name-variant codes of a dataset. Safe to call after every import and before any search: it does
 * nothing when the stored codes are current. Returns false when they cannot be stored (read-only database),
 * in which case searchPeople computes them in memory instead.
 */
export function indexNameCodes(db: Db, datasetId: string): boolean {
  const stamp = datasetInfo(db, datasetId).importedAt;
  const current = () => {
    try {
      const r = db.prepare('SELECT stamp, version FROM name_codes_state WHERE dataset_id = ?').get(datasetId) as any;
      return r?.stamp === stamp && r.version === PHONETIC_VERSION;
    } catch { return false; } // table not created yet
  };
  if (current()) return true;
  try {
    db.exec(CODE_SCHEMA);
    tx(db, () => {
      db.prepare('DELETE FROM name_codes WHERE dataset_id = ?').run(datasetId);
      const ins = db.prepare('INSERT OR IGNORE INTO name_codes (dataset_id, code, person_id) VALUES (?,?,?)');
      for (const [code, id] of nameCodeRows(db, datasetId)) ins.run(datasetId, code, id);
      db.prepare('INSERT OR REPLACE INTO name_codes_state (dataset_id, stamp, version) VALUES (?,?,?)').run(datasetId, stamp, PHONETIC_VERSION);
    });
    return true;
  } catch {
    return false; // read-only handle (the MCP server) or a database another process is writing
  }
}

/** Ids of people with a name word that shares one of the codes. */
function peopleWithCodes(db: Db, datasetId: string, codes: string[]): string[] {
  if (!codes.length) return [];
  if (indexNameCodes(db, datasetId)) {
    return (db.prepare('SELECT DISTINCT person_id FROM name_codes WHERE dataset_id = ? AND code IN (SELECT value FROM json_each(?))').all(datasetId, JSON.stringify(codes)) as any[]).map((r) => r.person_id);
  }
  const stamp = datasetInfo(db, datasetId).importedAt;
  let mem = memCodes.get(datasetId);
  if (mem?.stamp !== stamp) {
    mem = { stamp, byCode: new Map() };
    for (const [code, id] of nameCodeRows(db, datasetId)) (mem.byCode.get(code) ?? mem.byCode.set(code, []).get(code)!).push(id);
    memCodes.set(datasetId, mem);
  }
  return [...new Set(codes.flatMap((c) => mem.byCode.get(c) ?? []))];
}

export interface SearchParams {
  datasetId: string;
  /** Name words. A leading "~" turns on similar spellings, the same as `phonetic`. */
  query?: string;
  /** Also match names that sound like the query words (Daitch-Mokotoff Soundex). Exact matches rank first. */
  phonetic?: boolean;
  birthYear?: number;
  tolerance?: number;
  place?: string;
  includeUnknownBirth?: boolean;
  limit?: number;
}

export function searchPeople(db: Db, p: SearchParams) {
  const limit = Math.min(p.limit ?? 25, BOUNDS.maxResults);
  const rawQuery = (p.query ?? '').trim();
  const phonetic = !!p.phonetic || rawQuery.startsWith('~');
  // Each word keeps its original spelling next to the normalised token: ą, ę and ţ have their own phonetic codes.
  const words = rawQuery.replace(/^~\s*/, '').split(/\s+/).map((w) => ({ w, t: norm(w) })).filter((x) => x.t).slice(0, 8);
  const tokens = words.map((x) => x.t);
  const where = ['dataset_id = ?'];
  const args: (string | number)[] = [p.datasetId];
  for (const { w, t } of words) {
    const like = `%${t.replace(/[\\%_]/g, '\\$&')}%`;
    const similar = phonetic ? peopleWithCodes(db, p.datasetId, phoneticCodes(w)) : [];
    if (similar.length) { where.push(`(names_norm LIKE ? ESCAPE '\\' OR id IN (SELECT value FROM json_each(?)))`); args.push(like, JSON.stringify(similar)); }
    else { where.push(`names_norm LIKE ? ESCAPE '\\'`); args.push(like); }
  }
  if (p.place) { where.push(`places_norm LIKE ? ESCAPE '\\'`); args.push(`%${norm(p.place).replace(/[\\%_]/g, '\\$&')}%`); }
  const tol = p.tolerance ?? 5;
  let unknownBirthCount = 0;
  if (p.birthYear !== undefined) {
    const lo = p.birthYear - tol, hi = p.birthYear + tol + 1;
    unknownBirthCount = Number((db.prepare(`SELECT count(*) n FROM persons WHERE ${where.join(' AND ')} AND birth_lo IS NULL AND birth_hi IS NULL`).get(...args) as any).n);
    // Overlap test: a birth interval that could fall inside the window. Open-ended (before/after) intervals use their bound.
    where.push(`((birth_lo IS NULL AND birth_hi IS NULL AND ?) OR ((birth_hi IS NULL OR birth_hi >= ?) AND (birth_lo IS NULL OR birth_lo <= ?) AND NOT (birth_lo IS NULL AND birth_hi IS NULL)))`);
    args.push(p.includeUnknownBirth ? 1 : 0, lo, hi);
  }
  const rows = db.prepare(`SELECT id, xref, name, sex, birth_json, death_json, names_norm, birth_lo, birth_hi, EXISTS (SELECT 1 FROM json_each(doc, '$.events') WHERE json_extract(value, '$.tag') IN ('DEAT', 'BURI', 'CREM')) AS death_recorded FROM persons WHERE ${where.join(' AND ')} LIMIT 2000`).all(...args) as any[];
  const scored = rows.map((r) => {
    const primary = r.names_norm.split(' | ')[0];
    const primaryHits = tokens.filter((t) => primary.includes(t)).length;
    const mid = r.birth_lo !== null && r.birth_hi !== null ? (r.birth_lo + r.birth_hi) / 2 : (r.birth_lo ?? r.birth_hi);
    const dist = p.birthYear !== undefined && mid !== null ? Math.abs(mid - (p.birthYear + 0.5)) : null;
    const reasons: string[] = [];
    // A word that is not in any recorded name can only have matched through its phonetic code.
    const exact = tokens.every((t) => r.names_norm.includes(t));
    if (tokens.length) reasons.push(!exact ? 'sounds like the name searched (similar spelling)' : primaryHits === tokens.length ? 'primary name matches' : 'matched an alternate name');
    if (p.birthYear !== undefined) reasons.push(dist === null ? 'birth date unknown' : `birth ${dist < 1 ? 'within the year' : `about ${Math.round(dist)} years from ${p.birthYear}`}`);
    // Every exact match ranks above every sounds-like match.
    return { r, score: (exact ? 1000 : 0) + primaryHits * 10 - (dist ?? tol + 1), reasons, exact };
  }).sort((a, b) => b.score - a.score || a.r.name.localeCompare(b.r.name));
  const page = scored.slice(0, limit);
  const living = livingAmong(db, page.map(({ r }) => r.id));
  const idx = index(db, p.datasetId);
  const relIds = page.flatMap(({ r }) => [
    ...(idx.parentsOf.get(r.id) ?? []).map((l) => l.parentId),
    ...(idx.partnerFams.get(r.id) ?? []).flatMap((f) => idx.families.get(f)!.partners),
  ]);
  const rel = refs(db, relIds);
  return {
    total: scored.length,
    phonetic,
    truncated: scored.length > limit || rows.length === 2000,
    unknownBirthExcluded: p.birthYear !== undefined && !p.includeUnknownBirth ? unknownBirthCount : 0,
    results: page.map(({ r, reasons, exact }) => {
      const docRow = db.prepare('SELECT doc FROM persons WHERE id = ?').get(r.id) as any;
      const doc = JSON.parse(docRow.doc) as PersonDoc;
      const birthPlace = doc.events.find((e) => e.tag === 'BIRT' && e.place)?.place?.raw ?? null;
      return {
        person: rowToRef({ ...r, surname: doc.names[0]?.surname }, living),
        alternateNames: doc.names.slice(1).map((n) => n.full),
        birthPlace,
        parents: [...new Set((idx.parentsOf.get(r.id) ?? []).map((l) => l.parentId))].map((id) => rel.get(id)).filter(Boolean),
        partners: [...new Set((idx.partnerFams.get(r.id) ?? []).flatMap((f) => idx.families.get(f)!.partners))].filter((id) => id !== r.id).map((id) => rel.get(id)).filter(Boolean),
        matchReasons: reasons,
        match: exact ? 'exact' as const : 'phonetic' as const,
      };
    }),
  };
}

// ---------- family
export function getFamily(db: Db, personId: string) {
  const ds = datasetOf(db, personId);
  const idx = index(db, ds);
  const parentLinks = idx.parentsOf.get(personId) ?? [];
  const parentFamilies = (idx.childFams.get(personId) ?? []).map((fid) => idx.families.get(fid)!);
  const partnerFamilies = (idx.partnerFams.get(personId) ?? []).map((fid) => idx.families.get(fid)!);
  const siblingIds = new Set<string>();
  for (const f of parentFamilies) f.children.forEach((c) => c !== personId && siblingIds.add(c));
  const halfIds = new Set<string>();
  for (const l of parentLinks) for (const fid of idx.partnerFams.get(l.parentId) ?? []) {
    if (parentFamilies.some((f) => f.id === fid)) continue;
    idx.families.get(fid)!.children.forEach((c) => c !== personId && !siblingIds.has(c) && halfIds.add(c));
  }
  const allIds = [
    ...parentLinks.map((l) => l.parentId), ...siblingIds, ...halfIds,
    ...partnerFamilies.flatMap((f) => [...f.partners, ...f.children]),
  ];
  const r = refs(db, allIds);
  const byChild = (fid: string, cid: string) => (idx.parentsOf.get(cid) ?? []).filter((l) => l.familyId === fid);
  return {
    parents: parentLinks.map((l) => ({ person: r.get(l.parentId)!, familyId: l.familyId, pedigree: l.pedigree, pedigreeRaw: l.pedigreeRaw ?? null })),
    parentFamilies: parentFamilies.map((f) => ({ familyId: f.id, xref: f.xref, partners: f.partners, explicitUnknown: f.explicitUnknown ?? [] })),
    siblings: [...siblingIds].map((id) => ({ person: r.get(id)!, relation: 'listed in the same parents\' family record' })),
    halfSiblings: [...halfIds].map((id) => ({ person: r.get(id)!, relation: 'shares a parent through a different family record (calculated)' })),
    partnerships: partnerFamilies.map((f) => ({
      familyId: f.id, xref: f.xref,
      // GEDCOM 7 @VOID@ roles: the file says a partner or child exists without giving a record
      explicitUnknown: f.explicitUnknown ?? [],
      partners: f.partners.filter((p) => p !== personId).map((p) => r.get(p)!),
      events: f.events,
      children: f.children.map((c) => ({ person: r.get(c)!, links: byChild(f.id, c).map((l) => ({ parentId: l.parentId, pedigree: l.pedigree })) })),
    })),
  };
}

function lookups(db: Db, datasetId: string, citations: Citation[], events: Event[]) {
  const srcIds = [...new Set(citations.map((c) => c.sourceId).filter(Boolean) as string[])];
  const plIds = [...new Set(events.map((e) => e.place?.id).filter(Boolean) as string[])];
  const sources: Record<string, SourceDoc> = {};
  if (srcIds.length) for (const r of db.prepare('SELECT doc FROM sources WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?))').all(datasetId, JSON.stringify(srcIds)) as any[]) {
    const s = JSON.parse(r.doc) as SourceDoc;
    sources[s.id] = s;
  }
  const places: Record<string, PlaceDoc> = {};
  if (plIds.length) for (const r of db.prepare('SELECT * FROM places WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?))').all(datasetId, JSON.stringify(plIds)) as any[]) places[r.id] = rowToPlace(r);
  return { sources, places };
}

const allCitations = (p: PersonDoc) => [...p.citations, ...p.names.flatMap((n) => n.citations), ...p.events.flatMap((e) => e.citations)];

/** Facts with more than one differing stated value. Calculated here; nothing is overwritten. */
export function conflicts(p: PersonDoc) {
  const out: { fact: string; eventIds: string[]; values: string[] }[] = [];
  for (const tag of ['BIRT', 'DEAT', 'BURI', 'CHR', 'BAPM']) {
    const evs = p.events.filter((e) => e.tag === tag);
    if (evs.length < 2) continue;
    const vals = evs.map((e) => `${e.date?.label ?? 'no date'}${e.place ? `, ${e.place.raw}` : ''}`);
    if (new Set(vals).size > 1) out.push({ fact: evs[0].label, eventIds: evs.map((e) => e.id), values: vals });
  }
  if (new Set(p.sex).size > 1) out.push({ fact: 'Sex', eventIds: [], values: p.sex });
  return out;
}

export function getPerson(db: Db, id: string) {
  const { doc, raw, datasetId } = personDoc(db, id);
  const family = getFamily(db, id);
  const familyEvents = family.partnerships.flatMap((p) => p.events);
  const { sources, places } = lookups(db, datasetId, [...allCitations(doc), ...familyEvents.flatMap((e) => e.citations)], [...doc.events, ...familyEvents]);
  const ref = refs(db, [id]).get(id)!;
  const ds = datasetInfo(db, datasetId);
  const incomplete: string[] = [];
  if (!doc.events.some((e) => e.tag === 'BIRT')) incomplete.push('No birth event recorded.');
  else if (!ref.birth || ref.birth.kind === 'unknown') incomplete.push('Birth event has no date.');
  if (!doc.events.some((e) => e.tag === 'DEAT')) incomplete.push('No death event recorded (this is missing information, not evidence the person was living).');
  if (!allCitations(doc).length) incomplete.push('No source citations attached to this person.');
  if (!family.parents.length) incomplete.push('No parents recorded.');
  return {
    person: { ...doc, ref },
    family, sources, places,
    conflicts: conflicts(doc),
    incomplete,
    provenance: { datasetId, datasetName: ds.name, datasetKind: ds.kind, fileName: ds.fileName, importedAt: ds.importedAt, xref: doc.xref, line: doc.line, raw },
  };
}

// ---------- timeline
export function getTimeline(db: Db, personId: string, opts: { relatives?: boolean; extraPersonIds?: string[] } = {}) {
  const ds = datasetOf(db, personId);
  const idx = index(db, ds);
  const lanes: { personId: string; relation: string }[] = [{ personId, relation: 'selected' }];
  const add = (id: string, relation: string) => { if (!lanes.some((l) => l.personId === id)) lanes.push({ personId: id, relation }); };
  if (opts.relatives) {
    (idx.parentsOf.get(personId) ?? []).forEach((l) => add(l.parentId, `parent (${l.pedigree})`));
    for (const fid of idx.partnerFams.get(personId) ?? []) {
      const f = idx.families.get(fid)!;
      f.partners.forEach((p) => p !== personId && add(p, 'partner'));
      f.children.forEach((c) => add(c, 'child'));
    }
  }
  for (const id of (opts.extraPersonIds ?? []).slice(0, 10)) if (datasetOf(db, id) === ds) add(id, 'compared');
  const docs = lanes.map((l) => personDoc(db, l.personId).doc);
  const events: (Event & { personIds: string[] })[] = [];
  const seen = new Set<string>();
  docs.forEach((d) => d.events.forEach((e) => events.push({ ...e, personIds: [d.id] })));
  for (const d of docs) for (const fid of idx.partnerFams.get(d.id) ?? []) {
    const f = idx.families.get(fid)!;
    for (const e of f.events) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      events.push({ ...e, personIds: f.partners.filter((p) => lanes.some((l) => l.personId === p)) });
    }
  }
  const { sources, places } = lookups(db, ds, events.flatMap((e) => e.citations), events);
  const r = refs(db, lanes.map((l) => l.personId));
  const start = (e: Event) => e.date!.lo ?? e.date!.hi!; // chronological by earliest possible start
  const dated = events.filter((e) => sortYear(e.date) !== null).sort((a, b) => start(a) - start(b));
  return {
    lanes: lanes.map((l) => ({ ...l, person: r.get(l.personId)! })),
    events: dated,
    undated: events.filter((e) => sortYear(e.date) === null),
    sources, places,
  };
}

// ---------- evidence
export function getEvidence(db: Db, opts: { personId?: string; eventId?: string; sourceId?: string }) {
  if (opts.sourceId) {
    const r = db.prepare('SELECT doc, raw, dataset_id FROM sources WHERE id = ?').get(opts.sourceId) as any;
    if (!r) throw new ServiceError('not_found', `No source ${opts.sourceId}.`);
    // Citations that point at this source, found by scanning person and family docs of the dataset (bounded).
    const citing: { ownerId: string; factId: string; fact: string; page?: string }[] = [];
    const likeId = `%${opts.sourceId.replace(/[\\%_]/g, '\\$&')}%`;
    for (const table of ['persons', 'families']) {
      for (const row of db.prepare(`SELECT doc FROM ${table} WHERE dataset_id = ? AND doc LIKE ? ESCAPE '\\' LIMIT 200`).all(r.dataset_id, likeId) as any[]) {
        const d = JSON.parse(row.doc) as PersonDoc & FamilyDoc;
        for (const e of d.events) for (const c of e.citations) if (c.sourceId === opts.sourceId) citing.push({ ownerId: d.id, factId: e.id, fact: e.label, page: c.page });
        for (const n of d.names ?? []) for (const c of n.citations) if (c.sourceId === opts.sourceId) citing.push({ ownerId: d.id, factId: n.id, fact: 'Name', page: c.page });
        for (const c of d.citations) if (c.sourceId === opts.sourceId) citing.push({ ownerId: d.id, factId: d.id, fact: table === 'persons' ? 'Person (general)' : 'Family (general)', page: c.page });
      }
    }
    return { source: JSON.parse(r.doc) as SourceDoc, raw: r.raw as string | null, citedBy: citing.slice(0, BOUNDS.maxResults) };
  }
  if (opts.eventId) {
    const ownerId = opts.eventId.replace(/:e\d+$/, '');
    const isFam = ownerId.includes(':fam:');
    const row = db.prepare(`SELECT doc, raw, dataset_id FROM ${isFam ? 'families' : 'persons'} WHERE id = ?`).get(ownerId) as any;
    const doc = row && (JSON.parse(row.doc) as PersonDoc | FamilyDoc);
    const ev = doc?.events.find((e: Event) => e.id === opts.eventId);
    if (!ev) throw new ServiceError('not_found', `No event ${opts.eventId}.`);
    const { sources, places } = lookups(db, row.dataset_id, ev.citations, [ev]);
    const rawLines = (row.raw as string | null)?.split('\n') ?? [];
    const start = ev.line - doc.line;
    const block: string[] = [];
    if (start >= 0 && rawLines[start] !== undefined) {
      const lvl = Number(/^\s*(\d+)/.exec(rawLines[start])?.[1] ?? 0);
      block.push(rawLines[start]);
      for (let i = start + 1; i < rawLines.length; i++) {
        if (Number(/^\s*(\d+)/.exec(rawLines[i])?.[1] ?? 0) <= lvl) break;
        block.push(rawLines[i]);
      }
    }
    return { event: ev, ownerId, citations: ev.citations, sources, places, originalLines: block, originalLineNumber: ev.line, hasCitations: ev.citations.length > 0 };
  }
  if (opts.personId) {
    const { doc, datasetId } = personDoc(db, opts.personId);
    const { sources } = lookups(db, datasetId, allCitations(doc), []);
    return {
      personId: doc.id,
      facts: [
        ...doc.names.map((n) => ({ factId: n.id, fact: `Name: ${n.full}`, citations: n.citations })),
        ...doc.events.map((e) => ({ factId: e.id, fact: `${e.label}${e.date ? `, ${e.date.label}` : ''}${e.place ? `, ${e.place.raw}` : ''}`, citations: e.citations })),
        { factId: doc.id, fact: 'Person-level citations', citations: doc.citations },
      ],
      sources,
    };
  }
  throw new ServiceError('invalid', 'Give personId, eventId or sourceId.');
}

// ---------- places
export function rowToPlace(r: any): PlaceDoc {
  return { id: r.id, raw: r.raw, label: r.label, lat: r.lat, lon: r.lon, coordBasis: r.coord_basis, coordSource: r.coord_source };
}

export function listPlaces(db: Db, datasetId: string) {
  return (db.prepare('SELECT * FROM places WHERE dataset_id = ? ORDER BY label').all(datasetId) as any[]).map(rowToPlace);
}

export function setPlaceCoordinates(db: Db, placeId: string, coords: { lat: number; lon: number; basis: string } | null) {
  const r = db.prepare('SELECT id FROM places WHERE id = ?').get(placeId);
  if (!r) throw new ServiceError('not_found', `No place ${placeId}.`);
  if (coords) {
    if (!(Math.abs(coords.lat) <= 90 && Math.abs(coords.lon) <= 180)) throw new ServiceError('invalid', 'Latitude must be within ±90 and longitude within ±180.');
    db.prepare(`UPDATE places SET lat = ?, lon = ?, coord_basis = ?, coord_source = 'manual', updated_at = ? WHERE id = ?`).run(coords.lat, coords.lon, coords.basis.slice(0, 500), new Date().toISOString(), placeId);
  } else {
    db.prepare(`UPDATE places SET lat = NULL, lon = NULL, coord_basis = NULL, coord_source = NULL, updated_at = ? WHERE id = ?`).run(new Date().toISOString(), placeId);
  }
  return rowToPlace(db.prepare('SELECT * FROM places WHERE id = ?').get(placeId));
}

// ---------- graph neighbourhood
export interface GraphParams { focusId: string; up?: number; down?: number; expand?: string[]; pedigrees?: Pedigree[]; maxNodes?: number }

export function graphNeighborhood(db: Db, p: GraphParams) {
  const ds = datasetOf(db, p.focusId);
  const idx = index(db, ds);
  const up = Math.min(p.up ?? 3, BOUNDS.maxGraphDepth), down = Math.min(p.down ?? 2, BOUNDS.maxGraphDepth);
  const maxNodes = Math.min(p.maxNodes ?? 250, BOUNDS.maxGraphNodes);
  const allowed = new Set<Pedigree>(p.pedigrees?.length ? p.pedigrees : ['birth', 'adopted', 'foster', 'step', 'sealing', 'other', 'unspecified']);
  const gen = new Map<string, number>();
  const lineCount = new Map<string, number>(); // how many included children lead up to this ancestor
  let truncated = false;
  const include = (id: string, g: number) => {
    if (gen.has(id)) return true;
    if (gen.size >= maxNodes) { truncated = true; return false; }
    gen.set(id, g);
    return true;
  };
  include(p.focusId, 0);
  const parentsOk = (id: string) => (idx.parentsOf.get(id) ?? []).filter((l) => allowed.has(l.pedigree));
  const childrenOk = (id: string) => (idx.childrenOf.get(id) ?? []).filter((l) => allowed.has(l.pedigree));

  let frontier = [p.focusId];
  for (let d = 1; d <= up && frontier.length; d++) {
    const next: string[] = [];
    for (const id of frontier) for (const l of parentsOk(id)) {
      lineCount.set(l.parentId, (lineCount.get(l.parentId) ?? 0) + 1);
      if (!gen.has(l.parentId) && include(l.parentId, -d)) next.push(l.parentId);
    }
    frontier = next;
  }
  const addPartners = (id: string) => {
    for (const fid of idx.partnerFams.get(id) ?? []) for (const q of idx.families.get(fid)!.partners) include(q, gen.get(id)!);
  };
  addPartners(p.focusId);
  frontier = [p.focusId];
  for (let d = 1; d <= down && frontier.length; d++) {
    const next: string[] = [];
    for (const id of frontier) for (const l of childrenOk(id)) if (!gen.has(l.childId) && include(l.childId, d)) { next.push(l.childId); addPartners(l.childId); }
    frontier = next;
  }
  for (const id of (p.expand ?? []).slice(0, 50)) {
    if (!gen.has(id)) continue;
    const g = gen.get(id)!;
    for (const l of parentsOk(id)) include(l.parentId, g - 1);
    addPartners(id);
    for (const l of childrenOk(id)) include(l.childId, g + 1);
  }

  const ids = [...gen.keys()];
  const r = refs(db, ids);
  const nodes = ids.map((id) => ({
    ...r.get(id)!,
    generation: gen.get(id)!,
    focus: id === p.focusId,
    hiddenParents: parentsOk(id).filter((l) => !gen.has(l.parentId)).length,
    // recorded parent links left out by the `pedigrees` filter (parent not shown), as distinct from parents not recorded at all
    filteredParents: new Set((idx.parentsOf.get(id) ?? []).filter((l) => !allowed.has(l.pedigree) && !gen.has(l.parentId)).map((l) => l.parentId)).size,
    hiddenChildren: childrenOk(id).filter((l) => !gen.has(l.childId)).length,
    hiddenPartners: (idx.partnerFams.get(id) ?? []).flatMap((f) => idx.families.get(f)!.partners).filter((q) => !gen.has(q)).length,
    repeatedAncestorLines: (lineCount.get(id) ?? 0) > 1 ? lineCount.get(id)! : 0,
  }));
  type UnionChild = { id: string; pedigree: string; links: { parentId: string; pedigree: Pedigree; pedigreeRaw?: string }[] };
  const unions: { id: string; xref: string; partners: string[]; children: UnionChild[]; marriage: string | null }[] = [];
  const famIds = new Set(ids.flatMap((id) => [...(idx.partnerFams.get(id) ?? []), ...(idx.childFams.get(id) ?? [])]));
  for (const fid of famIds) {
    const f = idx.families.get(fid)!;
    const partners = f.partners.filter((q) => gen.has(q));
    const children = f.children.filter((c) => gen.has(c)).map((c) => {
      const types = [...new Set((idx.parentsOf.get(c) ?? []).filter((l) => l.familyId === fid && gen.has(l.parentId)).map((l) => l.pedigree))];
      return { id: c, pedigree: types.length === 1 ? types[0] : types.length ? `mixed: ${types.join(' / ')}` : 'unspecified', allowed: types.some((t) => allowed.has(t as Pedigree)) || !types.length };
    }).filter((c) => c.allowed).map(({ id, pedigree }) => ({
      id, pedigree,
      // one entry per recorded parent in this family record, exactly as stored (not merged, not filtered)
      links: (idx.parentsOf.get(id) ?? []).filter((l) => l.familyId === fid).map((l) => ({ parentId: l.parentId, pedigree: l.pedigree, ...(l.pedigreeRaw ? { pedigreeRaw: l.pedigreeRaw } : {}) })),
    }));
    if (partners.length + (children.length ? 1 : 0) < 2) continue;
    unions.push({ id: f.id, xref: f.xref, partners, children, marriage: f.events.find((e) => e.tag === 'MARR')?.date?.label ?? null });
  }
  return { focusId: p.focusId, nodes, unions, truncated, limits: { up, down, maxNodes } };
}

// ---------- relationship
const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ord = (n: number) => ORD[n] ?? `${n}th`;
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const greats = (n: number) => (n <= 0 ? '' : n === 1 ? 'great-' : `${n}x great-`);

/**
 * Kinship term for B as seen from A, given generations from each to their closest common ancestor(s).
 * Gender-neutral by design. `half` when only one common ancestor (not a couple) is shared.
 */
export function kinshipTerm(dA: number, dB: number, half = false): string {
  const h = half ? 'half-' : '';
  if (dA === 0 && dB === 0) return 'same person';
  if (dA === 0) return dB === 1 ? 'child' : dB === 2 ? 'grandchild' : `${greats(dB - 2)}grandchild`;
  if (dB === 0) return dA === 1 ? 'parent' : dA === 2 ? 'grandparent' : `${greats(dA - 2)}grandparent`;
  if (dA === 1 && dB === 1) return `${h}sibling`;
  if (dA === 1) {
    if (dB === 2) return `${h}niece or nephew`;
    const g = greats(dB - 3);
    return `${h}${g}grand-niece or ${g}grand-nephew`;
  }
  if (dB === 1) {
    if (dA === 2) return `${h}aunt or uncle`;
    const g = greats(dA - 3);
    return `${h}${g}grand-aunt or ${g}grand-uncle`;
  }
  const degree = Math.min(dA, dB) - 1;
  const removed = Math.abs(dA - dB);
  return `${h}${ord(degree)} cousin${removed ? ` ${times(removed)} removed` : ''}`;
}

type Step = { from: string; to: string; relation: 'parent' | 'child' | 'partner'; familyId: string; pedigree?: Pedigree };

export function findRelationship(db: Db, aId: string, bId: string, opts: { maxDepth?: number; maxPaths?: number } = {}) {
  const ds = datasetOf(db, aId);
  if (datasetOf(db, bId) !== ds) throw new ServiceError('invalid', 'Both people must be in the same dataset.');
  const idx = index(db, ds);
  const maxDepth = Math.min(opts.maxDepth ?? 20, BOUNDS.maxRelationshipDepth);
  const maxPaths = Math.min(opts.maxPaths ?? 5, BOUNDS.maxPaths);

  // Ancestor maps with the shortest up-path to each ancestor (visited set guards against cycles).
  const ancestors = (start: string) => {
    const m = new Map<string, { d: number; path: Step[] }>([[start, { d: 0, path: [] }]]);
    let frontier = [start];
    for (let d = 1; d <= maxDepth && frontier.length; d++) {
      const next: string[] = [];
      for (const id of frontier) for (const l of idx.parentsOf.get(id) ?? []) {
        if (m.has(l.parentId)) continue;
        m.set(l.parentId, { d, path: [...m.get(id)!.path, { from: id, to: l.parentId, relation: 'parent', familyId: l.familyId, pedigree: l.pedigree }] });
        next.push(l.parentId);
        if (m.size > 50_000) throw new ServiceError('limit', 'Ancestor search exceeded 50,000 people.');
      }
      frontier = next;
    }
    return m;
  };
  const A = ancestors(aId), B = ancestors(bId);
  const common = [...A.keys()].filter((k) => B.has(k)).sort((x, y) => A.get(x)!.d + B.get(x)!.d - (A.get(y)!.d + B.get(y)!.d)).slice(0, 200);

  // Upward path from start to target that avoids the given people (target excepted). Null when none exists.
  const pathTo = (start: string, target: string, avoid: Set<string>): Step[] | null => {
    if (avoid.has(start)) return null;
    if (start === target) return [];
    const prev = new Map<string, Step>();
    const seen = new Set([start]);
    let frontier = [start];
    for (let d = 1; d <= maxDepth && frontier.length; d++) {
      const next: string[] = [];
      for (const id of frontier) for (const l of idx.parentsOf.get(id) ?? []) {
        if (seen.has(l.parentId) || (avoid.has(l.parentId) && l.parentId !== target)) continue;
        seen.add(l.parentId);
        prev.set(l.parentId, { from: id, to: l.parentId, relation: 'parent', familyId: l.familyId, pedigree: l.pedigree });
        if (l.parentId === target) {
          const out: Step[] = [];
          for (let s = prev.get(target); s; s = prev.get(s.from)) out.unshift(s);
          return out;
        }
        next.push(l.parentId);
      }
      frontier = next;
    }
    return null;
  };
  const verts = (start: string, path: Step[]) => [start, ...path.map((s) => s.to)];

  // A common ancestor counts as a separate connection only when a line from A and a line from B meet at it
  // without sharing anyone else (otherwise the closer shared person is the real connection). Repeated
  // ancestors can give the same pair several independent lines; up to three per ancestor are found.
  const found: { c: string; pa: Step[]; pb: Step[] }[] = [];
  for (const c of common) {
    const blocked = new Set<string>();
    for (let attempt = 0; attempt < 3; attempt++) {
      let pa = pathTo(aId, c, blocked);
      let pb = pa && pathTo(bId, c, new Set([...blocked, ...verts(aId, pa)].filter((v) => v !== c)));
      if (!pb) {
        pb = pathTo(bId, c, blocked);
        pa = pb && pathTo(aId, c, new Set([...blocked, ...verts(bId, pb)].filter((v) => v !== c)));
      }
      if (!pa || !pb) break;
      found.push({ c, pa, pb });
      for (const v of [...verts(aId, pa), ...verts(bId, pb)]) if (v !== aId && v !== bId && v !== c) blocked.add(v);
      if (blocked.size === 0) break; // direct line with no intermediates: nothing more to vary
    }
  }
  // A couple reached through the same intermediate people is one connection.
  const groups: { key: string; members: typeof found }[] = [];
  for (const f of found) {
    const key = [verts(aId, f.pa).slice(0, -1).join('>'), verts(bId, f.pb).slice(0, -1).join('>')].join('|');
    const types = (x: typeof f) => [...x.pa, ...x.pb].map((st) => st.pedigree).join();
    const g = groups.find((x) => x.key === key && x.members.every((m) => types(m) === types(f) && (idx.partnerFams.get(m.c) ?? []).some((fid) => idx.families.get(fid)!.partners.includes(f.c))));
    if (g) g.members.push(f); else groups.push({ key, members: [f] });
  }
  const r = refs(db, [aId, bId, ...found.flatMap((f) => [f.c, ...f.pa.map((x) => x.to), ...f.pb.map((x) => x.to)])]);
  const blood = groups.slice(0, maxPaths).map(({ members }) => {
    const { pa, pb } = members[0];
    const a = { d: pa.length, path: pa }, b = { d: pb.length, path: pb };
    const g = members.map((m) => m.c);
    const path = [...a.path, ...b.path.slice().reverse().map((s) => ({ from: s.to, to: s.from, relation: 'child' as const, familyId: s.familyId, pedigree: s.pedigree }))];
    const types = [...new Set(path.map((s) => s.pedigree!))];
    // Half relationships: the two lines leave the common ancestor through different family records.
    // When both lines share one family record that lists a single partner, full vs half cannot be determined.
    const topA = a.path[a.path.length - 1], topB = b.path[b.path.length - 1];
    const half = !!topA && !!topB && topA.familyId !== topB.familyId && g.length === 1;
    const undetermined = !!topA && !!topB && !half && (idx.families.get(topA.familyId)?.partners.length ?? 0) < 2;
    const term = kinshipTerm(a.d, b.d, half);
    let qualifier: string;
    if (types.every((t) => t === 'birth')) qualifier = 'Every link on this path is recorded as a birth relationship in the file.';
    else if (types.some((t) => t === 'adopted' || t === 'step' || t === 'foster')) qualifier = `This path includes ${types.filter((t) => t !== 'birth').join(', ')} links, so it is not a biological relationship.`;
    else qualifier = `This path includes links whose type is ${types.filter((t) => t !== 'birth').join(', ')} in the file, so it is a genealogical relationship as recorded, not a confirmed biological one.`;
    return {
      kind: a.d === 0 ? 'ancestor' : b.d === 0 ? 'descendant' : 'shared-ancestor',
      term: `${r.get(bId)?.name ?? bId} is ${r.get(aId)?.name ?? aId}'s ${term}`,
      termOnly: term,
      basis: 'calculated' as const,
      commonAncestors: g.map((id) => r.get(id)!),
      generationsFromA: a.d, generationsFromB: b.d, half, linkTypes: types, path,
      via: [...a.path.slice(0, -1).map((x) => r.get(x.to)?.name), ...b.path.slice(0, -1).map((x) => r.get(x.to)?.name)].filter(Boolean),
      qualifier: undetermined ? `${qualifier} Only one shared ancestor is recorded in that family, so full versus half relationship cannot be determined.` : qualifier,
    };
  });

  // Shortest connecting paths over parent, child and partner edges (catches in-law and step connections).
  const paths: Step[][] = [];
  if (aId !== bId) {
    const dist = new Map<string, number>([[aId, 0]]);
    const preds = new Map<string, Step[]>();
    let frontier = [aId];
    let reached = false;
    for (let d = 1; d <= maxDepth && frontier.length && !reached; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        const steps: Step[] = [
          ...(idx.parentsOf.get(id) ?? []).map((l) => ({ from: id, to: l.parentId, relation: 'parent' as const, familyId: l.familyId, pedigree: l.pedigree })),
          ...(idx.childrenOf.get(id) ?? []).map((l) => ({ from: id, to: l.childId, relation: 'child' as const, familyId: l.familyId, pedigree: l.pedigree })),
          ...(idx.partnerFams.get(id) ?? []).flatMap((fid) => idx.families.get(fid)!.partners.filter((q) => q !== id).map((q) => ({ from: id, to: q, relation: 'partner' as const, familyId: fid }))),
        ];
        for (const s of steps) {
          const seen = dist.get(s.to);
          if (seen !== undefined && seen < d) continue;
          if (seen === undefined) { dist.set(s.to, d); next.push(s.to); }
          (preds.get(s.to) ?? preds.set(s.to, []).get(s.to)!).push(s);
          if (s.to === bId) reached = true;
        }
        if (dist.size > 100_000) throw new ServiceError('limit', 'Path search exceeded 100,000 people.');
      }
      frontier = next;
    }
    const walk = (node: string, acc: Step[]) => {
      if (paths.length >= maxPaths) return;
      if (node === aId) { paths.push(acc.slice().reverse()); return; }
      for (const s of preds.get(node) ?? []) if (!acc.some((x) => x.from === s.from)) walk(s.from, [...acc, s]);
    };
    if (reached) walk(bId, []);
  }
  const stepIds = paths.flat().flatMap((s) => [s.from, s.to]).concat(blood.flatMap((b) => b.path.flatMap((s) => [s.from, s.to])));
  const names = refs(db, stepIds);
  const explain = (s: Step) => {
    const f = names.get(s.from)?.name ?? s.from, t = names.get(s.to)?.name ?? s.to;
    const fam = idx.families.get(s.familyId)?.xref ?? s.familyId;
    if (s.relation === 'partner') return `${f} and ${t} are partners in family record ${fam}.`;
    if (s.relation === 'parent') return `${t} is recorded as a parent of ${f} in family ${fam} (link type: ${s.pedigree}).`;
    return `${t} is recorded as a child of ${f} in family ${fam} (link type: ${s.pedigree}).`;
  };
  const classify = (steps: Step[]) => {
    if (steps.some((s) => s.relation === 'partner')) return 'includes a partner link';
    const rel = steps.map((s) => s.relation).join(',');
    if (/^(parent,?)+$/.test(rel)) return 'ancestor';
    if (/^(child,?)+$/.test(rel)) return 'descendant';
    if (/^(parent,)*parent,(child,?)+$/.test(rel)) return 'shared-ancestor';
    return 'through a shared descendant or mixed links';
  };
  return {
    a: refs(db, [aId]).get(aId)!, b: refs(db, [bId]).get(bId)!,
    // every person named in a step, so clients can draw paths without parsing the explanations
    people: Object.fromEntries(names),
    relationships: blood.map((b) => ({ ...b, steps: b.path.map((s) => ({ ...s, explanation: explain(s) })) })),
    connectingPaths: paths.map((steps) => ({ kind: classify(steps), length: steps.length, steps: steps.map((s) => ({ ...s, explanation: explain(s) })) })),
    note: blood.length > 1 ? 'More than one common-ancestor connection exists (for example through repeated ancestors). Each is listed separately.' : blood.length === 0 && paths.length ? 'No common ancestor is recorded; the shortest connections run through partner or mixed links.' : blood.length === 0 ? `No connection found within ${maxDepth} steps.` : null,
  };
}

function ancestorsOf(idx: Index, id: string, maxDepth: number): Set<string> {
  const seen = new Set<string>();
  let frontier = [id];
  for (let d = 0; d < maxDepth && frontier.length; d++) {
    const next: string[] = [];
    for (const x of frontier) for (const l of idx.parentsOf.get(x) ?? []) if (!seen.has(l.parentId)) { seen.add(l.parentId); next.push(l.parentId); }
    frontier = next;
  }
  return seen;
}

/** Ancestors of root up to depth, by generation, without duplicates (cycle-safe). */
export function ancestorGenerations(db: Db, rootId: string, depth: number) {
  const idx = index(db, datasetOf(db, rootId));
  const gens: { generation: number; positionsKnown: number; people: string[] }[] = [];
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];
  for (let g = 1; g <= Math.min(depth, 12); g++) {
    let positions = 0;
    const people = new Set<string>();
    const next: string[] = [];
    for (const id of frontier) for (const l of idx.parentsOf.get(id) ?? []) {
      positions++;
      people.add(l.parentId);
      if (!seen.has(l.parentId)) { seen.add(l.parentId); next.push(l.parentId); }
    }
    gens.push({ generation: g, positionsKnown: positions, people: [...people] });
    frontier = [...people];
    if (!next.length && !people.size) break;
  }
  return gens;
}

export function coverage(db: Db, rootId: string, depth = 5) {
  const gens = ancestorGenerations(db, rootId, depth);
  const all = gens.flatMap((g) => g.people);
  const docs = new Map(all.map((id) => [id, personDoc(db, id).doc]));
  return {
    rootId,
    notes: [
      'Expected positions double each generation (2, 4, 8 ...). Known positions counts recorded parent links walked from the root, so a repeated ancestor fills more than one position, and adoptive links can add positions beyond the expected count.',
      'Unique people counts each person once per generation. The citation, date and conflict columns are counts out of those unique people (shown as "n of total").',
      'Having a citation or a filled field does not mean a fact is accurate.',
    ],
    generations: gens.map((g) => {
      const ds = g.people.map((id) => docs.get(id)!);
      return {
        generation: g.generation,
        expectedPositions: 2 ** g.generation,
        positionsKnown: g.positionsKnown,
        uniquePeople: ds.length,
        withAnyCitation: ds.filter((d) => allCitations(d).length > 0).length,
        withBirthDate: ds.filter((d) => d.events.some((e) => e.tag === 'BIRT' && e.date && e.date.kind !== 'unknown')).length,
        withDeathDate: ds.filter((d) => d.events.some((e) => e.tag === 'DEAT' && e.date && e.date.kind !== 'unknown')).length,
        withConflicts: ds.filter((d) => conflicts(d).length > 0).length,
      };
    }),
  };
}

export function datasetOverview(db: Db, datasetId: string) {
  const idx = index(db, datasetId);
  const ids = (db.prepare('SELECT id FROM persons WHERE dataset_id = ?').all(datasetId) as any[]).map((r) => r.id as string);
  // union-find for disconnected groups
  const parent = new Map(ids.map((i) => [i, i]));
  const size = new Map(ids.map((i) => [i, 1]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    for (let c = x; c !== r;) { const n = parent.get(c)!; parent.set(c, r); c = n; } // full path compression
    return r;
  };
  const unite = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return;
    let ra = find(a), rb = find(b);
    if (ra === rb) return;
    if (size.get(ra)! < size.get(rb)!) [ra, rb] = [rb, ra]; // union by size keeps trees shallow on long chains
    parent.set(rb, ra); size.set(ra, size.get(ra)! + size.get(rb)!);
  };
  for (const f of idx.families.values()) { const m = [...f.partners, ...f.children]; for (let i = 1; i < m.length; i++) unite(m[0], m[i]); }
  const sizes = new Map<string, number>();
  for (const i of ids) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
  return { info: datasetInfo(db, datasetId), people: ids.length, connectedGroups: sizes.size, largestGroup: Math.max(0, ...sizes.values()) };
}
