// Tree checkup: what the imported tree can show evidence for, what needs checking, and what the file did not carry.
// Every number is counted from the stored records and the import summary; nothing is estimated or scored.
// Review marks (the researcher's own status and note per fact and per finding) live in fact_review and
// finding_review, keyed by stable keys (see checkupText.ts) so they survive a re-import.
import type { Db } from './db.ts';
import { getSetting, setSetting, tx } from './db.ts';
import { APPROX_TOLERANCE } from './dates.ts';
import { runRules } from './rules.ts';
import { ServiceError, ancestorGenerations, datasetInfo, index, refs } from './service.ts';
import { possiblyLiving } from '../shared/living.ts';
import type { Event, FamilyDoc, ParsedDate, PersonDoc, PersonRef } from '../shared/types.ts';
import {
  CHECKUP_RULES, CHECKUP_RULE_TEXT, FACT_STATUSES, FACT_STATUS_TEXT, FINDING_STATUSES, FINDING_STATUS_TEXT, LOOK_FOR, NOTE_MAX,
  factKeys, findingKey, localId,
  type CheckupRule, type FactStatus, type FindingStatus, type LogMeta, type LogRow,
} from './checkupText.ts';

export const CHECKUP_LIMITS = { maxGroups: 300, maxMarked: 300, maxOrphans: 200, maxGenerations: 10 };

export interface CheckupFact {
  id: string; key: string; ownerKind: 'person' | 'family'; ownerId: string;
  tag: string; label: string; date: ParsedDate | null; place: string | null; citations: number; line: number;
}
export interface CheckupFinding {
  key: string; rule: CheckupRule; severity: 'review' | 'info'; explanation: string;
  personIds: string[]; factIds: string[]; status: FindingStatus; note: string;
}
interface ReviewRow { key: string; status: string; note: string; ownerKey: string; label: string; updatedAt: string }

// ---------- scan (cached per process, keyed on the import timestamp like the dataset index)
interface Scan {
  stamp: string;
  people: string[];
  facts: Map<string, CheckupFact>;
  byKey: Map<string, string>;
  personFacts: Map<string, string[]>;
  familyFacts: Map<string, string[]>;
  deathRecorded: Set<string>;
  findings: Omit<CheckupFinding, 'status' | 'note'>[];
  totals: { facts: number; cited: number; personFacts: number; familyFacts: number; wholePeople: number; wholeFamilies: number };
}
const scans = new Map<string, Scan>();

function scan(db: Db, datasetId: string): Scan {
  const idx = index(db, datasetId); // throws not_found for an unknown dataset
  const hit = scans.get(datasetId);
  if (hit?.stamp === idx.stamp) return hit;
  const s: Scan = {
    stamp: idx.stamp, people: [], facts: new Map(), byKey: new Map(), personFacts: new Map(), familyFacts: new Map(),
    deathRecorded: new Set(), findings: [], totals: { facts: 0, cited: 0, personFacts: 0, familyFacts: 0, wholePeople: 0, wholeFamilies: 0 },
  };
  const add = (events: Event[], bucket: Map<string, string[]>, ownerId: string) => {
    const keys = factKeys(datasetId, events);
    const ids: string[] = [];
    for (const e of events) {
      const key = keys.get(e.id)!;
      s.facts.set(e.id, { id: e.id, key, ownerKind: e.ownerKind, ownerId: e.ownerId, tag: e.tag, label: e.label, date: e.date, place: e.place?.raw ?? null, citations: e.citations.length, line: e.line });
      s.byKey.set(key, e.id);
      ids.push(e.id);
      s.totals.facts++;
      if (e.citations.length) s.totals.cited++;
    }
    bucket.set(ownerId, ids);
    return ids.length;
  };
  const docs = new Map<string, PersonDoc>();
  for (const r of db.prepare('SELECT doc FROM persons WHERE dataset_id = ? ORDER BY id').all(datasetId) as { doc: string }[]) {
    const p = JSON.parse(r.doc) as PersonDoc;
    docs.set(p.id, p);
    s.people.push(p.id);
    s.totals.personFacts += add(p.events, s.personFacts, p.id);
    if (p.citations.length) s.totals.wholePeople++;
    if (p.events.some((e) => e.tag === 'DEAT' || e.tag === 'BURI' || e.tag === 'CREM')) s.deathRecorded.add(p.id);
  }
  for (const f of idx.families.values() as Iterable<FamilyDoc>) {
    s.totals.familyFacts += add(f.events, s.familyFacts, f.id);
    if (f.citations.length) s.totals.wholeFamilies++;
  }

  const { out } = runRules(db, datasetId, s.people, new Set(CHECKUP_RULES), Infinity, docs);
  const used = new Map<string, number>();
  for (const f of out) {
    let key = findingKey(datasetId, f.rule, f.personIds, f.factIds.map((id) => s.facts.get(id)?.key ?? id));
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    if (n) key = `${key}#${n}`;
    s.findings.push({ key, rule: f.rule as CheckupRule, severity: f.severity, explanation: f.explanation, personIds: f.personIds, factIds: f.factIds });
  }
  scans.set(datasetId, s);
  return s;
}

// ---------- review marks
const reviewRows = (db: Db, table: 'fact_review' | 'finding_review', datasetId: string): Map<string, ReviewRow> => {
  const col = table === 'fact_review' ? 'fact_key' : 'finding_key';
  const rows = db.prepare(`SELECT ${col} AS key, status, note, owner_key AS ownerKey, label, updated_at AS updatedAt FROM ${table} WHERE dataset_id = ?`).all(datasetId) as unknown as ReviewRow[];
  return new Map(rows.map((r) => [r.key, r]));
};

function writeReview(db: Db, table: 'fact_review' | 'finding_review', datasetId: string, key: string, status: string, note: string, isDefault: boolean, ownerKey: string, label: string) {
  const col = table === 'fact_review' ? 'fact_key' : 'finding_key';
  // The default status with no note is "no mark": nothing is stored for it.
  if (isDefault && !note) { db.prepare(`DELETE FROM ${table} WHERE dataset_id = ? AND ${col} = ?`).run(datasetId, key); return; }
  db.prepare(`INSERT INTO ${table} (dataset_id, ${col}, status, note, owner_key, label, updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(dataset_id, ${col}) DO UPDATE SET status = excluded.status, note = excluded.note, owner_key = excluded.owner_key, label = excluded.label, updated_at = excluded.updated_at`)
    .run(datasetId, key, status, note, ownerKey, label, new Date().toISOString());
}

const cleanNote = (n: string | undefined) => (n ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
const factLabel = (f: CheckupFact) => `${f.label}${f.date && f.date.kind !== 'unknown' ? `, ${f.date.label}` : ''}${f.place ? `, ${f.place}` : ''}`;

function datasetOfEvent(db: Db, eventId: string): string {
  const ownerId = eventId.replace(/:e\d+$/, '');
  const r = db.prepare(`SELECT dataset_id FROM ${ownerId.includes(':fam:') ? 'families' : 'persons'} WHERE id = ?`).get(ownerId) as { dataset_id: string } | undefined;
  if (!r) throw new ServiceError('not_found', `No event ${eventId}.`);
  return r.dataset_id;
}

export interface FactReview { eventId: string; status: FactStatus; note: string }

/** Review marks for the given events (all in one dataset). Events with no mark are "unreviewed". */
export function factReviews(db: Db, datasetId: string, eventIds: string[]): Record<string, FactReview> {
  const s = scan(db, datasetId);
  const rows = reviewRows(db, 'fact_review', datasetId);
  const out: Record<string, FactReview> = {};
  for (const id of eventIds) {
    const f = s.facts.get(id);
    if (!f) continue;
    const r = rows.get(f.key);
    out[id] = { eventId: id, status: (r?.status as FactStatus) ?? 'unreviewed', note: r?.note ?? '' };
  }
  return out;
}

/** Marks for one person's own facts and the facts of the family records they are a partner in (what the inspector lists). */
export function personFactReviews(db: Db, personId: string) {
  const r = db.prepare('SELECT dataset_id FROM persons WHERE id = ?').get(personId) as { dataset_id: string } | undefined;
  if (!r) throw new ServiceError('not_found', `No person ${personId}.`);
  const s = scan(db, r.dataset_id);
  const idx = index(db, r.dataset_id);
  const ids = [...(s.personFacts.get(personId) ?? []), ...(idx.partnerFams.get(personId) ?? []).flatMap((f) => s.familyFacts.get(f) ?? [])];
  return { personId, reviews: factReviews(db, r.dataset_id, ids) };
}

export function setFactReview(db: Db, eventId: string, input: { status: FactStatus; note?: string }): FactReview {
  if (!FACT_STATUSES.includes(input.status)) throw new ServiceError('invalid', 'Unknown fact status.');
  const datasetId = datasetOfEvent(db, eventId);
  const f = scan(db, datasetId).facts.get(eventId);
  if (!f) throw new ServiceError('not_found', `No event ${eventId}.`);
  const note = cleanNote(input.note);
  writeReview(db, 'fact_review', datasetId, f.key, input.status, note, input.status === 'unreviewed', localId(datasetId, f.ownerId), factLabel(f));
  return { eventId, status: input.status, note };
}

export function setFindingReview(db: Db, datasetId: string, key: string, input: { status: FindingStatus; note?: string }) {
  if (!FINDING_STATUSES.includes(input.status)) throw new ServiceError('invalid', 'Unknown finding status.');
  const s = scan(db, datasetId);
  const f = s.findings.find((x) => x.key === key);
  if (!f) throw new ServiceError('not_found', 'That finding is no longer reported for this dataset.');
  const note = cleanNote(input.note);
  const label = `${CHECKUP_RULE_TEXT[f.rule]}: ${f.factIds.map((id) => s.facts.get(id)).filter((x) => !!x).map(factLabel).join(' | ') || 'record as a whole'}`;
  writeReview(db, 'finding_review', datasetId, key, input.status, note, input.status === 'needs_research', localId(datasetId, f.personIds[0] ?? ''), label.slice(0, 600));
  return { key, status: input.status, note };
}

/** Review marks whose fact or finding is no longer in the dataset (after a re-import of a changed file). */
function orphans(db: Db, datasetId: string, s: Scan) {
  const liveFindings = new Set(s.findings.map((f) => f.key));
  const facts = [...reviewRows(db, 'fact_review', datasetId).values()].filter((r) => !s.byKey.has(r.key));
  const findings = [...reviewRows(db, 'finding_review', datasetId).values()].filter((r) => !liveFindings.has(r.key));
  return { facts, findings };
}

export function clearOrphans(db: Db, datasetId: string) {
  const o = orphans(db, datasetId, scan(db, datasetId));
  tx(db, () => {
    const delF = db.prepare('DELETE FROM fact_review WHERE dataset_id = ? AND fact_key = ?');
    for (const r of o.facts) delF.run(datasetId, r.key);
    const delG = db.prepare('DELETE FROM finding_review WHERE dataset_id = ? AND finding_key = ?');
    for (const r of o.findings) delG.run(datasetId, r.key);
  });
  return { removed: o.facts.length + o.findings.length };
}

/**
 * Copies review marks from another dataset (an earlier export of the same tree, which gets a new dataset id
 * because its content differs). Marks already present in the target are kept. Marks that match nothing in the
 * target show up as orphaned there. The home person is copied too when the target has none and the record exists.
 */
export function carryReviews(db: Db, fromId: string, toId: string) {
  if (fromId === toId) throw new ServiceError('invalid', 'Choose a different dataset to copy from.');
  datasetInfo(db, fromId);
  const s = scan(db, toId);
  const copied = tx(db, () => {
    let n = 0;
    for (const [table, col] of [['fact_review', 'fact_key'], ['finding_review', 'finding_key']] as const) {
      n += Number(db.prepare(`INSERT OR IGNORE INTO ${table} (dataset_id, ${col}, status, note, owner_key, label, updated_at)
        SELECT ?, ${col}, status, note, owner_key, label, updated_at FROM ${table} WHERE dataset_id = ?`).run(toId, fromId).changes);
    }
    return n;
  });
  const home = getHomePerson(db, fromId);
  if (home && !getHomePerson(db, toId)) {
    const candidate = `${toId}:${localId(fromId, home)}`;
    if (s.personFacts.has(candidate)) setHomePerson(db, toId, candidate);
  }
  const o = orphans(db, toId, s);
  return { copied, orphaned: o.facts.length + o.findings.length };
}

/** Removes marks and home-person settings of datasets that no longer exist (deleted in the app). */
export function purgeDeletedDatasets(db: Db) {
  db.exec(`DELETE FROM fact_review WHERE dataset_id NOT IN (SELECT id FROM datasets);
    DELETE FROM finding_review WHERE dataset_id NOT IN (SELECT id FROM datasets);
    DELETE FROM settings WHERE key LIKE 'checkup.home.%' AND substr(key, 14) NOT IN (SELECT id FROM datasets);`);
}

// ---------- home person (the root the per-generation counts start from; one per dataset)
const homeKey = (datasetId: string) => `checkup.home.${datasetId}`;

export function getHomePerson(db: Db, datasetId: string): string | null {
  const id = getSetting(db, homeKey(datasetId));
  if (!id) return null;
  const r = db.prepare('SELECT dataset_id FROM persons WHERE id = ?').get(id) as { dataset_id: string } | undefined;
  return r?.dataset_id === datasetId ? id : null; // the record may be gone after a re-import
}

export function setHomePerson(db: Db, datasetId: string, personId: string | null) {
  datasetInfo(db, datasetId);
  if (personId === null) { db.prepare('DELETE FROM settings WHERE key = ?').run(homeKey(datasetId)); return { homePersonId: null }; }
  const r = db.prepare('SELECT dataset_id FROM persons WHERE id = ?').get(personId) as { dataset_id: string } | undefined;
  if (r?.dataset_id !== datasetId) throw new ServiceError('invalid', 'That person is not in this dataset.');
  setSetting(db, homeKey(datasetId), personId);
  return { homePersonId: personId };
}

// ---------- what the file did not carry (import summary only)
const SKIPPED = new Set(['malformed_line', 'line_too_long', 'orphan_line', 'too_deep']);

function dropped(summary: ReturnType<typeof datasetInfo>['summary']) {
  const isMedia = (path: string) => path.split('.').pop() === 'OBJE';
  let mediaRecords = 0, mediaLinks = 0;
  const tags: { path: string; count: number }[] = [];
  for (const [path, count] of Object.entries(summary.unsupportedTags)) {
    if (path === 'OBJE') mediaRecords += count;
    else if (isMedia(path)) mediaLinks += count;
    else tags.push({ path, count });
  }
  tags.sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : 1)); // code-unit order: the same on every machine
  const count = (pred: (code: string) => boolean) => summary.warnings.filter((w) => pred(w.code)).length;
  return {
    mediaRecords, mediaLinks,
    uninterpretedTags: tags, uninterpretedTotal: tags.reduce((n, t) => n + t.count, 0),
    unparsedDates: count((c) => c === 'unparsed_date'),
    unresolvedPointers: count((c) => c === 'unresolved_reference'),
    skippedLines: count((c) => SKIPPED.has(c)),
    /** True when the importer stopped listing warnings, so the three counts above are lower bounds. */
    atLeast: summary.warnings.some((w) => w.code === 'warnings_truncated'),
    basis: 'Counted from the import summary of this file. Recordsift cannot see what the program or site that exported it held, only what is and is not present in this file.',
  };
}

// ---------- report
const GEN_LABEL = (g: number) => (g === 0 ? 'Home person' : g === 1 ? 'Parents' : g === 2 ? 'Grandparents' : g === 3 ? 'Great-grandparents' : `${g - 2}x great-grandparents`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface CheckupParams { datasetId: string; rootId?: string; depth?: number }

export function checkup(db: Db, p: CheckupParams) {
  const info = datasetInfo(db, p.datasetId);
  const s = scan(db, p.datasetId);
  const idx = index(db, p.datasetId);
  const homePersonId = getHomePerson(db, p.datasetId);
  const rootId = p.rootId ?? homePersonId;
  if (rootId && !s.personFacts.has(rootId)) throw new ServiceError('invalid', 'The chosen root person is not in this dataset.');

  // Facts with and without a citation, per ancestor generation of the root.
  const depth = Math.min(p.depth ?? 6, CHECKUP_LIMITS.maxGenerations);
  const generations = rootId ? [{ generation: 0, people: [rootId] }, ...ancestorGenerations(db, rootId, depth).filter((g) => g.people.length)].map((g) => {
    const ids = new Set<string>();
    for (const pid of g.people) {
      for (const id of s.personFacts.get(pid) ?? []) ids.add(id);
      for (const fid of idx.partnerFams.get(pid) ?? []) for (const id of s.familyFacts.get(fid) ?? []) ids.add(id);
    }
    const cited = [...ids].filter((id) => s.facts.get(id)!.citations > 0).length;
    return { generation: g.generation, label: GEN_LABEL(g.generation), people: g.people.length, facts: ids.size, cited, uncited: ids.size - cited };
  }) : [];

  // Findings with the researcher's status, grouped under the first person each one names.
  const findingMarks = reviewRows(db, 'finding_review', p.datasetId);
  const findings: CheckupFinding[] = s.findings.map((f) => {
    const r = findingMarks.get(f.key);
    return { ...f, status: (r?.status as FindingStatus) ?? 'needs_research', note: r?.note ?? '' };
  });
  const byRule = Object.fromEntries(CHECKUP_RULES.map((r) => [r, { total: 0, open: 0 }])) as Record<CheckupRule, { total: number; open: number }>;
  const groupsMap = new Map<string, CheckupFinding[]>();
  for (const f of findings) {
    byRule[f.rule].total++;
    if (f.status === 'needs_research') byRule[f.rule].open++;
    const k = f.personIds[0] ?? '';
    (groupsMap.get(k) ?? groupsMap.set(k, []).get(k)!).push(f);
  }
  const allGroups = [...groupsMap].map(([personId, list]) => ({ personId, open: list.filter((f) => f.status === 'needs_research').length, findings: list }))
    .sort((a, b) => b.open - a.open || b.findings.length - a.findings.length || (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0));
  const groups = allGroups.slice(0, CHECKUP_LIMITS.maxGroups);

  // Fact marks.
  const factMarks = reviewRows(db, 'fact_review', p.datasetId);
  const statusCounts = Object.fromEntries(FACT_STATUSES.map((st) => [st, 0])) as Record<FactStatus, number>;
  const marked: { eventId: string; personId: string | null; status: FactStatus; note: string }[] = [];
  for (const r of factMarks.values()) {
    const id = s.byKey.get(r.key);
    if (!id) continue;
    statusCounts[r.status as FactStatus]++;
    const f = s.facts.get(id)!;
    marked.push({ eventId: id, personId: f.ownerKind === 'person' ? f.ownerId : idx.families.get(f.ownerId)?.partners[0] ?? null, status: r.status as FactStatus, note: r.note });
  }
  statusCounts.unreviewed = s.totals.facts - statusCounts.working_theory - statusCounts.proven - statusCounts.disproven;
  marked.sort((a, b) => FACT_STATUSES.indexOf(a.status) - FACT_STATUSES.indexOf(b.status) || (a.eventId < b.eventId ? -1 : 1));
  const markedPage = marked.filter((x) => x.status !== 'unreviewed' || x.note).slice(0, CHECKUP_LIMITS.maxMarked);

  const o = orphans(db, p.datasetId, s);
  const orphanRow = (r: ReviewRow) => ({ key: r.key, status: r.status, note: r.note, label: r.label, record: r.ownerKey, personId: s.personFacts.has(`${p.datasetId}:${r.ownerKey}`) ? `${p.datasetId}:${r.ownerKey}` : null, updatedAt: r.updatedAt });
  const orphanedFacts = o.facts.slice(0, CHECKUP_LIMITS.maxOrphans).map(orphanRow);
  const orphanedFindings = o.findings.slice(0, CHECKUP_LIMITS.maxOrphans).map(orphanRow);
  const copyFrom = (db.prepare(`SELECT d.id, d.name, d.kind, (SELECT count(*) FROM fact_review f WHERE f.dataset_id = d.id) + (SELECT count(*) FROM finding_review g WHERE g.dataset_id = d.id) AS marks
    FROM datasets d WHERE d.id <> ? ORDER BY d.imported_at DESC`).all(p.datasetId) as { id: string; name: string; kind: string; marks: number }[]).filter((d) => d.marks > 0);

  // Everything the page needs to show a listed finding, mark or orphan without another request.
  const factIds = new Set([...groups.flatMap((g) => g.findings.flatMap((f) => f.factIds)), ...markedPage.map((x) => x.eventId)]);
  const facts: Record<string, CheckupFact> = {};
  for (const id of factIds) { const f = s.facts.get(id); if (f) facts[id] = f; }
  const personIds = [
    ...(rootId ? [rootId] : []), ...(homePersonId ? [homePersonId] : []), ...groups.flatMap((g) => g.findings.flatMap((f) => f.personIds)),
    ...Object.values(facts).flatMap((f) => (f.ownerKind === 'person' ? [f.ownerId] : idx.families.get(f.ownerId)?.partners ?? [])),
    ...[...orphanedFacts, ...orphanedFindings].flatMap((x) => (x.personId ? [x.personId] : [])),
  ];
  const people: Record<string, PersonRef> = Object.fromEntries(refs(db, personIds));
  const factReviewsById: Record<string, { status: FactStatus; note: string }> = {};
  for (const f of Object.values(facts)) { const r = factMarks.get(f.key); if (r) factReviewsById[f.id] = { status: r.status as FactStatus, note: r.note }; }
  const familyPartners: Record<string, string[]> = {};
  for (const f of Object.values(facts)) if (f.ownerKind === 'family') familyPartners[f.ownerId] = idx.families.get(f.ownerId)?.partners ?? [];

  const { facts: total, cited } = s.totals;
  const dateOpen = byRule.chronology.open + byRule.parent_child_dates.open;
  const citedPercent = total ? Math.round((100 * cited) / total) : 0;
  const { wholePeople, wholeFamilies } = s.totals;
  const wholeRecords = wholePeople + wholeFamilies;
  // Without this, a file that cites on whole records (Gramps does) reads as "0% cite a source" and looks broken.
  const citeClause = wholeRecords
    ? `${citedPercent}% cite a source directly, ${plural(wholeRecords, 'record cites', 'records cite')} one as a whole`
    : `${citedPercent}% cite a source`;
  const headline = total
    ? `${plural(total, 'fact', 'facts')}, ${citeClause}, ${dateOpen === 1 ? '1 date check needs review' : `${dateOpen} date checks need review`}`
    : 'No facts are recorded in this file';

  return {
    dataset: { id: info.id, name: info.name, kind: info.kind, fileName: info.fileName, importedAt: info.importedAt },
    homePersonId, rootId: rootId ?? null,
    headline,
    facts: {
      total, cited, uncited: total - cited, citedPercent,
      people: s.people.length, families: idx.families.size, onPeople: s.totals.personFacts, onFamilies: s.totals.familyFacts,
      /** People and family records with a citation attached to the record itself rather than to one of its facts. */
      onWholeRecord: { people: wholePeople, families: wholeFamilies },
      definitions: [
        `A fact is one event or attribute recorded for a person (birth, death, residence, occupation and so on) or for a couple (marriage, divorce). This file has ${plural(s.totals.personFacts, 'fact', 'facts')} on ${plural(s.people.length, 'person', 'people')} and ${plural(s.totals.familyFacts, 'fact', 'facts')} on ${plural(idx.families.size, 'family record', 'family records')}. Names and parent links are not counted.`,
        `"Cites a source" means at least one citation is attached to that fact itself: ${cited} of ${total}. A citation attached only to the person as a whole does not count, because the file does not say which fact it supports.${wholeRecords ? ` In this file ${plural(wholePeople, 'person', 'people')} and ${plural(wholeFamilies, 'family record', 'family records')} have a citation attached to the whole record. Some programs, Gramps among them, cite this way. A person's whole-record citations are listed under "General citations" when you open them.` : ''}`,
        `"Date checks" are the open findings under Chronology (${byRule.chronology.open} of ${byRule.chronology.total}) and Parent ages (${byRule.parent_child_dates.open} of ${byRule.parent_child_dates.total}). A finding stops counting once you mark it "Reviewed, fine" or "Intentional".`,
        'A cited fact is not a proven fact, and an uncited one is not wrong. These are counts of what the file records, not a score.',
      ],
    },
    generations,
    generationNote: 'Counted from the home person upwards. Each row is the people of that generation reached through recorded parent links of any type, counted once per row, with their own facts plus the facts of the family records they are a partner in (a marriage is counted once per row).',
    findings: {
      total: findings.length, open: findings.filter((f) => f.status === 'needs_research').length, byRule,
      groups, groupsTotal: allGroups.length,
      tolerance: `Approximate dates (ABT, CAL, EST) are widened by ${APPROX_TOLERANCE} years either way before comparison. Findings mark things to check; they do not say a fact is wrong, and nothing is changed.`,
    },
    dropped: dropped(info.summary),
    review: { statusCounts, marked: markedPage, markedTotal: marked.length, orphanedFacts, orphanedFindings, orphanedTotal: o.facts.length + o.findings.length, copyFrom },
    factsById: facts, factReviewsById, people, familyPartners,
  };
}
export type CheckupReport = ReturnType<typeof checkup>;

// ---------- research to-do
export interface LogParams { datasetId: string; includeLiving?: boolean; now?: Date }

/**
 * Open findings and "working theory" facts as rows for the research log. People who may still be living are
 * left out unless includeLiving is set; an item is left out when any person it names may be living.
 */
export function researchLog(db: Db, p: LogParams): { rows: LogRow[]; meta: LogMeta } {
  const info = datasetInfo(db, p.datasetId);
  const s = scan(db, p.datasetId);
  const idx = index(db, p.datasetId);
  const now = p.now ?? new Date();
  const findingMarks = reviewRows(db, 'finding_review', p.datasetId);
  const factMarks = reviewRows(db, 'fact_review', p.datasetId);
  const open = s.findings.filter((f) => (findingMarks.get(f.key)?.status ?? 'needs_research') === 'needs_research');
  const theories = [...factMarks.values()].filter((r) => r.status === 'working_theory' && s.byKey.has(r.key)).map((r) => ({ fact: s.facts.get(s.byKey.get(r.key)!)!, note: r.note }));
  const ownersOf = (f: CheckupFact) => (f.ownerKind === 'person' ? [f.ownerId] : idx.families.get(f.ownerId)?.partners ?? []);
  const people = refs(db, [...open.flatMap((f) => f.personIds), ...theories.flatMap((t) => ownersOf(t.fact))]);
  const living = (id: string) => possiblyLiving({ birth: people.get(id)?.birth ?? null, deathRecorded: s.deathRecorded.has(id) }, now);
  const logFact = (id: string) => { const f = s.facts.get(id); return f ? [{ tag: f.tag, label: f.label, date: f.date, place: f.place, citations: f.citations }] : []; };
  const who = (id: string | undefined) => ({ personId: id ?? '', personXref: (id && people.get(id)?.xref) || '', personName: (id && people.get(id)?.name) || '' });

  const rows: LogRow[] = [];
  let excludedLiving = 0;
  for (const f of open) {
    if (!p.includeLiving && f.personIds.some(living)) { excludedLiving++; continue; }
    rows.push({
      kind: 'finding', ...who(f.personIds[0]), topic: CHECKUP_RULE_TEXT[f.rule], facts: f.factIds.flatMap(logFact),
      alsoInvolves: f.personIds.slice(1).map((id) => ({ id, name: people.get(id)?.name ?? id })),
      lookFor: f.rule === 'chronology' && f.severity === 'info' ? LOOK_FOR.lifespan : LOOK_FOR[f.rule],
      status: FINDING_STATUS_TEXT.needs_research, note: findingMarks.get(f.key)?.note ?? '',
    });
  }
  for (const t of theories) {
    const owners = ownersOf(t.fact);
    if (!p.includeLiving && owners.some(living)) { excludedLiving++; continue; }
    rows.push({
      kind: 'working_theory', ...who(owners[0]), topic: FACT_STATUS_TEXT.working_theory, facts: logFact(t.fact.id),
      alsoInvolves: owners.slice(1).map((id) => ({ id, name: people.get(id)?.name ?? id })),
      lookFor: `${LOOK_FOR.working_theory}${t.fact.citations ? '' : ' No source is cited for it yet.'}`,
      status: FACT_STATUS_TEXT.working_theory, note: t.note,
    });
  }
  rows.sort((a, b) => (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0));
  return {
    rows,
    meta: {
      datasetName: info.name, datasetKind: info.kind, generatedOn: now.toISOString().slice(0, 10), includeLiving: !!p.includeLiving, excludedLiving,
      open: rows.filter((r) => r.kind === 'finding').length, workingTheories: rows.filter((r) => r.kind === 'working_theory').length,
    },
  };
}
