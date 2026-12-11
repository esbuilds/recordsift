// Deterministic research checks. Each finding names the rule, the facts involved, and why it needs review.
// Nothing here changes data. Approximate dates are widened by APPROX_TOLERANCE before comparison, and
// open-ended or unparsed dates never trigger a chronology finding.
import type { Db } from './db.ts';
import { norm } from './db.ts';
import { APPROX_TOLERANCE, looseBounds } from './dates.ts';
import { BOUNDS, ServiceError, ancestorGenerations, conflicts, datasetInfo, index, personDoc, refs } from './service.ts';
import type { Event, FamilyDoc, Finding, FindingFact, PersonDoc } from '../shared/types.ts';

export const RULES = {
  chronology: 'Events of one person whose dates cannot be in the stated order, even allowing for uncertainty, including events dated more than a year after the death or burial.',
  parent_child_dates: 'A child born when a recorded parent would have been very young, very old, or already dead.',
  missing_citation: 'A birth, death or marriage fact with no source citation attached to it.',
  conflicting_values: 'More than one differing value recorded for the same fact.',
  reused_given_name: 'Two children in one family record share a given name and their recorded lifespans could overlap. Often a later child named after one who died, sometimes a duplicate entry.',
  import_problem: 'Unresolved pointers, duplicate identifiers or relationship loops reported during import.',
} as const;
export type RuleId = keyof typeof RULES;

const POSTHUMOUS = new Set(['BURI', 'CREM', 'PROB']);
const fmt = (e: Event) => `${e.label} (${e.date?.label ?? 'no date'})`;

/** True only when `a` must be later than `b` under every reading of both dates. */
const surelyAfter = (a: Event | undefined, b: Event | undefined, slack = 0) => {
  if (!a?.date || !b?.date) return false;
  const [aLo] = looseBounds(a.date);
  const [, bHi] = looseBounds(b.date);
  return aLo !== null && bHi !== null && aLo >= bHi + slack; // hi is an exclusive bound
};

function chronology(p: PersonDoc, out: Finding[]) {
  const birth = p.events.filter((e) => e.tag === 'BIRT');
  const death = p.events.filter((e) => e.tag === 'DEAT');
  for (const b of birth) for (const d of death) if (surelyAfter(b, d)) {
    out.push({ rule: 'chronology', category: 'needs review', severity: 'review', personIds: [p.id], factIds: [b.id, d.id], explanation: `${fmt(d)} appears to come before ${fmt(b)}.` });
  }
  for (const bap of p.events.filter((e) => e.tag === 'CHR' || e.tag === 'BAPM')) for (const b of birth) if (surelyAfter(b, bap)) {
    out.push({ rule: 'chronology', category: 'needs review', severity: 'review', personIds: [p.id], factIds: [bap.id, b.id], explanation: `${fmt(bap)} appears to come before ${fmt(b)}.` });
  }
  for (const bur of p.events.filter((e) => e.tag === 'BURI' || e.tag === 'CREM')) for (const d of death) if (surelyAfter(d, bur)) {
    out.push({ rule: 'chronology', category: 'needs review', severity: 'review', personIds: [p.id], factIds: [bur.id, d.id], explanation: `${fmt(bur)} appears to come before ${fmt(d)}.` });
  }
  for (const e of p.events) {
    if (POSTHUMOUS.has(e.tag) || e.tag === 'DEAT') continue;
    for (const d of death) if (surelyAfter(e, d, 1)) {
      out.push({ rule: 'chronology', category: 'needs review', severity: 'review', personIds: [p.id], factIds: [e.id, d.id], explanation: `${fmt(e)} appears to be more than a year after ${fmt(d)}.` });
    }
    for (const b of birth) if (e.tag !== 'BIRT' && surelyAfter(b, e)) {
      if (e.tag === 'CHR' || e.tag === 'BAPM') continue; // reported above
      out.push({ rule: 'chronology', category: 'needs review', severity: 'review', personIds: [p.id], factIds: [e.id, b.id], explanation: `${fmt(e)} appears to come before ${fmt(b)}.` });
    }
  }
  // Events after burial or cremation. Only reported when the death rule above did not already cover the event,
  // so a person with a burial but no death date is still checked.
  for (const bur of p.events.filter((x) => x.tag === 'BURI' || x.tag === 'CREM')) for (const e of p.events) {
    if (POSTHUMOUS.has(e.tag) || e.tag === 'DEAT') continue;
    if (!surelyAfter(e, bur, 1) || death.some((d) => surelyAfter(e, d, 1))) continue;
    out.push({ rule: 'chronology', category: 'needs review', severity: 'review', personIds: [p.id], factIds: [e.id, bur.id], explanation: `${fmt(e)} appears to be more than a year after ${fmt(bur)}.` });
  }
  const [bLo, bHi] = looseBounds(birth[0]?.date);
  const [dLo] = looseBounds(death[0]?.date);
  if (bHi !== null && dLo !== null && dLo - bHi > 110 && bLo !== null) {
    out.push({ rule: 'chronology', category: 'needs review', severity: 'info', personIds: [p.id], factIds: [birth[0].id, death[0].id], explanation: `Lifespan of more than 110 years even at the shortest reading (${fmt(birth[0])} to ${fmt(death[0])}). Possible, but often a sign two people were merged.` });
  }
}

function parentChild(db: Db, datasetId: string, p: PersonDoc, out: Finding[], cache: Map<string, PersonDoc>) {
  const idx = index(db, datasetId);
  const cb = p.events.find((e) => e.tag === 'BIRT' && e.date);
  if (!cb) return;
  for (const l of idx.parentsOf.get(p.id) ?? []) {
    if (l.pedigree !== 'birth' && l.pedigree !== 'unspecified') continue; // ages say little about adoptive or step links
    const parent = cache.get(l.parentId) ?? personDoc(db, l.parentId).doc;
    cache.set(parent.id, parent);
    const pb = parent.events.find((e) => e.tag === 'BIRT' && e.date);
    const pd = parent.events.find((e) => e.tag === 'DEAT' && e.date);
    const [cLo, cHi] = looseBounds(cb.date);
    const [pbLo, pbHi] = looseBounds(pb?.date);
    const name = parent.names[0]?.full ?? parent.id;
    // Firm finding when it holds under the widened reading of approximate dates; a doubtful one ('info')
    // when it holds only at the dates as written, so "about 1880" with a child in 1885 is still raised.
    const [tcLo, tcHi] = [cb.date!.lo, cb.date!.hi];
    const [tpLo, tpHi] = [pb?.date?.lo ?? null, pb?.date?.hi ?? null];
    const ageFinding = (firm: boolean, what: string) => out.push({
      rule: 'parent_child_dates', category: 'needs review', severity: firm ? 'review' : 'info', personIds: [p.id, parent.id], factIds: [cb.id, pb!.id],
      explanation: `${name} would have been ${what} at this child's birth${firm ? '' : ' if the approximate date is close to right'} (child ${fmt(cb)}, parent ${fmt(pb!)}).${firm ? '' : ' Possible only if it is off by several years.'}`,
    });
    if (cHi !== null && pbLo !== null && cHi - pbLo < 12) ageFinding(true, 'younger than 12');
    else if (tcHi !== null && tpLo !== null && tcHi - tpLo < 12) ageFinding(false, 'younger than 12');
    const oldest = parent.sex.includes('F') && !parent.sex.includes('M') ? 55 : 75;
    if (cLo !== null && pbHi !== null && cLo - pbHi > oldest) ageFinding(true, `older than ${oldest}`);
    else if (tcLo !== null && tpHi !== null && tcLo - tpHi > oldest) ageFinding(false, `older than ${oldest}`);
    const grace = parent.sex.includes('F') && !parent.sex.includes('M') ? 0 : 1; // a father may die before the birth
    if (pd && surelyAfter(cb, pd, grace)) {
      out.push({ rule: 'parent_child_dates', category: 'needs review', severity: 'review', personIds: [p.id, parent.id], factIds: [cb.id, pd.id], explanation: `This child's ${fmt(cb)} appears to be after ${name}'s ${fmt(pd)}${grace ? ' by more than a year' : ''}.` });
    }
  }
}

function missingCitations(db: Db, datasetId: string, p: PersonDoc, out: Finding[]) {
  const idx = index(db, datasetId);
  const facts = p.events.filter((e) => ['BIRT', 'DEAT'].includes(e.tag) && !e.citations.length);
  for (const fid of idx.partnerFams.get(p.id) ?? []) {
    const f = idx.families.get(fid)!;
    if (f.partners[0] !== p.id) continue; // report each marriage once
    facts.push(...f.events.filter((e) => e.tag === 'MARR' && !e.citations.length));
  }
  if (facts.length) {
    out.push({
      rule: 'missing_citation', category: 'missing evidence', severity: 'info', personIds: [p.id], factIds: facts.map((e) => e.id),
      explanation: `No citation attached to: ${facts.map(fmt).join('; ')}.${p.citations.length ? ' The person has general citations that may or may not cover these facts.' : ''}`,
    });
  }
}

function conflicting(p: PersonDoc, out: Finding[]) {
  for (const c of conflicts(p)) {
    out.push({ rule: 'conflicting_values', category: 'needs review', severity: 'review', personIds: [p.id], factIds: c.eventIds, explanation: `${c.fact} has ${c.values.length} differing values: ${c.values.join(' | ')}. All are kept; compare their sources.` });
  }
}

/** First dated event with one of the tags, else null. */
const firstDated = (p: PersonDoc, tags: string[]) => p.events.find((e) => tags.includes(e.tag) && e.date && e.date.kind !== 'unknown' && e.date.kind !== 'unparsed');

/**
 * Two children of one family record with the same given name. Skipped only when one child's death (or burial)
 * is certainly before the other's birth, the usual pattern of naming a later child after one who died.
 * Missing dates do not clear the pair: without them the lifespans could overlap.
 */
function reusedGivenName(f: FamilyDoc, doc: (id: string) => PersonDoc, seen: Set<string>, out: Finding[]) {
  if (f.children.length < 2 || seen.has(f.id)) return;
  seen.add(f.id);
  const byGiven = new Map<string, PersonDoc[]>();
  for (const cid of f.children) {
    const c = doc(cid);
    const given = norm(c.names[0]?.given ?? '');
    if (!given) continue;
    (byGiven.get(given) ?? byGiven.set(given, []).get(given)!).push(c);
  }
  for (const group of byGiven.values()) for (let i = 0; i < group.length; i++) for (let k = i + 1; k < group.length; k++) {
    const a = group[i], b = group[k];
    const end = (p: PersonDoc) => firstDated(p, ['DEAT']) ?? firstDated(p, ['BURI', 'CREM']);
    const aB = firstDated(a, ['BIRT']), bB = firstDated(b, ['BIRT']), aD = end(a), bD = end(b);
    // surelyAfter(x, y): x is later than y under every reading of both dates.
    if (surelyAfter(bB, aD) || surelyAfter(aB, bD)) continue;
    const facts = [aB, aD, bB, bD].filter(Boolean) as Event[];
    const life = (p: PersonDoc, bi?: Event, d?: Event) => `${p.names[0].full} (${bi ? fmt(bi) : 'birth not recorded'}, ${d ? fmt(d) : 'death not recorded'})`;
    const why = aB && bB && (aD || bD)
      ? 'The recorded dates allow both to have been alive at the same time.'
      : 'Not enough dates are recorded to tell whether one died before the other was born.';
    out.push({
      rule: 'reused_given_name', category: 'needs review', severity: 'review', personIds: [a.id, b.id], factIds: facts.map((e) => e.id),
      explanation: `Family ${f.xref} lists two children with the given name "${a.names[0].given}": ${life(a, aB, aD)} and ${life(b, bB, bD)}. ${why} This is often a later child named after one who died, and sometimes the same person entered twice. Compare their sources before changing anything.`,
    });
  }
}

export interface GapParams { datasetId: string; rootId?: string; depth?: number; rules?: RuleId[]; limit?: number }

/**
 * Runs the per-person and per-family rules over `ids` and returns every finding, with the document reader and
 * index it used. `stopAfter` bounds the work for paged callers; the tree checkup passes none and counts everything.
 * `docs` lets a caller that has already read the person documents hand them over.
 */
export function runRules(db: Db, datasetId: string, ids: string[], rules: Set<RuleId>, stopAfter = Infinity, docs?: Map<string, PersonDoc>) {
  const out: Finding[] = [];
  const cache = docs ?? new Map<string, PersonDoc>();
  const getDoc = (id: string) => {
    const hit = cache.get(id) ?? personDoc(db, id).doc;
    cache.set(id, hit);
    return hit;
  };
  const idx = index(db, datasetId);
  const seenFamilies = new Set<string>();
  for (const id of ids) {
    const doc = getDoc(id);
    if (rules.has('chronology')) chronology(doc, out);
    if (rules.has('parent_child_dates')) parentChild(db, datasetId, doc, out, cache);
    if (rules.has('missing_citation')) missingCitations(db, datasetId, doc, out);
    if (rules.has('conflicting_values')) conflicting(doc, out);
    if (rules.has('reused_given_name')) {
      // family records where this person is a child or a partner; each record is checked once
      for (const fid of [...(idx.childFams.get(id) ?? []), ...(idx.partnerFams.get(id) ?? [])]) reusedGivenName(idx.families.get(fid)!, getDoc, seenFamilies, out);
    }
    if (out.length > stopAfter) break;
  }
  return { out, getDoc, idx };
}

export function findResearchGaps(db: Db, p: GapParams) {
  const limit = Math.min(p.limit ?? 100, BOUNDS.maxFindings);
  const rules = new Set<RuleId>(p.rules?.length ? p.rules : (Object.keys(RULES) as RuleId[]));
  let ids: string[];
  let scope: string;
  if (p.rootId) {
    const depth = Math.min(p.depth ?? 4, 12);
    const root = personDoc(db, p.rootId);
    if (root.datasetId !== p.datasetId) throw new ServiceError('invalid', 'rootId is not in this dataset.');
    ids = [p.rootId, ...new Set(ancestorGenerations(db, p.rootId, depth).flatMap((g) => g.people))];
    scope = `${root.doc.names[0].full} and ancestors up to ${depth} generations (${ids.length} people)`;
  } else {
    ids = (db.prepare('SELECT id FROM persons WHERE dataset_id = ? ORDER BY id').all(p.datasetId) as any[]).map((r) => r.id);
    scope = `whole tree (${ids.length} people)`;
  }
  const { out, getDoc, idx } = runRules(db, p.datasetId, ids, rules, limit * 4);
  if (rules.has('import_problem') && !p.rootId) {
    for (const w of datasetInfo(db, p.datasetId).summary.warnings) {
      if (!['unresolved_reference', 'relationship_cycle', 'duplicate_xref'].includes(w.code)) continue;
      out.push({ rule: 'import_problem', category: 'import problem', severity: 'review', personIds: [], factIds: [], explanation: `${w.message}${w.line ? ` (line ${w.line})` : ''}` });
    }
  }
  const byRule: Record<string, number> = {};
  for (const f of out) byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
  const page = out.slice(0, limit);
  // Detail for every fact a listed finding points at (person events from the docs already read, family events from the index).
  const facts: Record<string, FindingFact> = {};
  const want = new Set(page.flatMap((f) => f.factIds));
  const addFact = (e: Event) => {
    if (want.has(e.id)) facts[e.id] = { id: e.id, ownerKind: e.ownerKind, ownerId: e.ownerId, tag: e.tag, label: e.label, date: e.date, place: e.place?.raw ?? null, citations: e.citations.length, line: e.line };
  };
  for (const f of page) for (const pid of f.personIds) {
    getDoc(pid).events.forEach(addFact);
    for (const fid of idx.partnerFams.get(pid) ?? []) idx.families.get(fid)!.events.forEach(addFact);
  }
  return {
    scope,
    rulesApplied: [...rules].map((r) => ({ id: r, description: RULES[r] })),
    approximateDateTolerance: `Approximate dates (ABT, CAL, EST) are widened by ±${APPROX_TOLERANCE} years before comparison.`,
    countsByRule: byRule,
    total: out.length,
    truncated: out.length > limit,
    findings: page,
    facts,
    people: Object.fromEntries([...refs(db, page.flatMap((f) => f.personIds))].map(([k, v]) => [k, { id: v.id, name: v.name }])),
  };
}
