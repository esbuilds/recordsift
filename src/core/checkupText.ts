// Pure parts of the tree checkup: status vocabularies, stable keys, and the research log formatter.
// No database or Node imports, so the browser UI and the tests can both use this file.
import type { Event, ParsedDate } from '../shared/types.ts';

export const FACT_STATUSES = ['unreviewed', 'working_theory', 'proven', 'disproven'] as const;
export type FactStatus = (typeof FACT_STATUSES)[number];
export const FACT_STATUS_TEXT: Record<FactStatus, string> = { unreviewed: 'Unreviewed', working_theory: 'Working theory', proven: 'Proven', disproven: 'Disproven' };

export const FINDING_STATUSES = ['needs_research', 'reviewed_fine', 'intentional'] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];
export const FINDING_STATUS_TEXT: Record<FindingStatus, string> = { needs_research: 'Needs research', reviewed_fine: 'Reviewed, fine', intentional: 'Intentional' };

export const NOTE_MAX = 500;

/** The checks the checkup groups by person. Missing citations are counted as facts, import problems under "dropped". */
export const CHECKUP_RULES = ['conflicting_values', 'chronology', 'parent_child_dates', 'reused_given_name'] as const;
export type CheckupRule = (typeof CHECKUP_RULES)[number];
export const CHECKUP_RULE_TEXT: Record<CheckupRule, string> = {
  conflicting_values: 'Conflicting facts', chronology: 'Chronology', parent_child_dates: 'Parent ages', reused_given_name: 'Reused given names',
};

/** What to look for next, per rule. Generic on purpose: it names no person, place or date, so it is safe in privacy mode. */
export const LOOK_FOR: Record<CheckupRule | 'working_theory' | 'lifespan', string> = {
  conflicting_values: 'Compare the source behind each value. Look for an original record (register entry, certificate, census page) that settles which one holds.',
  chronology: 'Check the original record for each date. One may be mistranscribed, or belong to another person of the same name.',
  lifespan: 'A lifespan over 110 years at its shortest reading. Check whether two people of the same name were merged into one record.',
  parent_child_dates: 'Check both birth records and whether this parent link is the right one. Look for a second person of the same name, or a non-birth relationship.',
  reused_given_name: 'Look for a death or burial of the earlier child before the later one was born, or for signs that one person was entered twice.',
  working_theory: 'Look for a source that proves or disproves this fact.',
};

const SEP = '\u001f';
const squash = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Record id without its dataset prefix ("demo:I9" -> "I9"), so keys match across imports of the same tree. */
export const localId = (datasetId: string, id: string) => (id.startsWith(`${datasetId}:`) ? id.slice(datasetId.length + 1) : id);

/**
 * Stable key per event of one owner record. Built from the record identifier and the fact as written (tag, type,
 * value, date text, place text), never from its position, so adding or reordering facts in a later export keeps
 * the key. Identical duplicates get #1, #2. If the date or place of a fact is edited upstream it becomes a
 * different fact: its old review mark is listed as orphaned instead of silently applying to the new value.
 */
export function factKeys(datasetId: string, events: Event[]): Map<string, string> {
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const e of events) {
    const base = [localId(datasetId, e.ownerId), e.tag, squash(e.type), squash(e.value).slice(0, 120), squash(e.date?.raw), squash(e.place?.raw)].join(SEP);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.set(e.id, n ? `${base}#${n}` : base);
  }
  return out;
}

/** Stable key for a finding: its rule, the records involved and the keys of the facts it points at. */
export function findingKey(datasetId: string, rule: string, personIds: string[], factKeyList: string[]): string {
  return [rule, personIds.map((p) => localId(datasetId, p)).sort().join(','), [...factKeyList].sort().join('\u001e')].join('\u001d');
}

// ---------- research log
export interface LogFact { tag: string; label: string; date: ParsedDate | null; place: string | null; citations: number }
export interface LogRow {
  kind: 'finding' | 'working_theory';
  /** Stable person id (dataset id plus the record identifier from the file). Empty for a family record with no partners. */
  personId: string;
  personXref: string;
  personName: string;
  topic: string;
  facts: LogFact[];
  alsoInvolves: { id: string; name: string }[];
  lookFor: string;
  status: string;
  note: string;
}
export interface LogMeta { datasetName: string; datasetKind: 'demo' | 'import'; generatedOn: string; includeLiving: boolean; excludedLiving: number; open: number; workingTheories: number }

/** The subset of the UI privacy mask the formatter needs. `makeMask()` from web/src/mask.ts satisfies it. */
export interface LogMask {
  on: boolean;
  nameText: (id: string, name: string) => string;
  place: (raw: string | null | undefined) => string;
  date: (d: ParsedDate | null | undefined) => string;
  text: (t: string | null | undefined) => string;
  event: (e: { tag: string; label: string }) => string;
}

const factText = (f: LogFact, m: LogMask) =>
  `${m.event(f)} ${f.date && f.date.kind !== 'unknown' ? m.date(f.date) : '(no date)'}${f.place ? `, ${m.place(f.place)}` : ''} (${f.citations ? `${f.citations} source${f.citations > 1 ? 's' : ''} cited` : 'no source cited'})`;
const person = (r: LogRow, m: LogMask) => (r.personId ? m.nameText(r.personId, r.personName) : 'Family record');
const csvCell = (c: string) => `"${(/^[=+\-@\t\r]/.test(c) ? `'${c}` : c).replace(/"/g, '""')}"`;
// Imported text and notes are data: neutralise anything Markdown or HTML would interpret.
const md = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]<>#|~]/g, '\\$&');

export const LOG_COLUMNS = ['person_id', 'person', 'type', 'fact', 'also_involves', 'look_for', 'status', 'note'] as const;

function preamble(meta: LogMeta, m: LogMask): string[] {
  const name = meta.datasetKind === 'demo' ? 'Demo data (synthetic family)' : m.on ? 'Imported tree' : meta.datasetName;
  return [
    `${name}, generated ${meta.generatedOn}.`,
    `${meta.open} open ${meta.open === 1 ? 'finding' : 'findings'} and ${meta.workingTheories} working ${meta.workingTheories === 1 ? 'theory' : 'theories'}.`,
    meta.includeLiving
      ? 'People who may still be living are included.'
      : `People who may still be living are left out (${meta.excludedLiving} ${meta.excludedLiving === 1 ? 'item' : 'items'} not listed). A person counts as possibly living unless a death or burial is recorded or their dates show a birth more than 110 years ago.`,
    ...(m.on ? ['Privacy mode was on: names, places, exact dates and notes are masked.'] : []),
  ];
}

export function formatResearchLog(rows: LogRow[], meta: LogMeta, m: LogMask, format: 'csv' | 'md'): string {
  if (format === 'csv') {
    const lines = [LOG_COLUMNS.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.personId, person(r, m), r.topic, r.facts.map((f) => factText(f, m)).join(' | '),
        r.alsoInvolves.map((p) => `${m.nameText(p.id, p.name)} [${p.id}]`).join('; '), r.lookFor, r.status, m.text(r.note),
      ].map(csvCell).join(','));
    }
    return lines.join('\n') + '\n';
  }
  const out = ['# Research to-do', '', ...preamble(meta, m).map(md), ''];
  if (!rows.length) out.push('Nothing to list.', '');
  const groups = new Map<string, LogRow[]>();
  for (const r of rows) (groups.get(r.personId) ?? groups.set(r.personId, []).get(r.personId)!).push(r);
  for (const [id, list] of groups) {
    out.push(`## ${md(person(list[0], m))}${id ? ` (${md(id)})` : ''}`, '');
    for (const r of list) {
      out.push(`- [ ] **${md(r.topic)}** (${md(r.status)})`);
      for (const f of r.facts) out.push(`  - Fact: ${md(factText(f, m))}`);
      if (r.alsoInvolves.length) out.push(`  - Also involves: ${r.alsoInvolves.map((p) => `${md(m.nameText(p.id, p.name))} (${md(p.id)})`).join(', ')}`);
      out.push(`  - Look for: ${md(r.lookFor)}`);
      if (r.note) out.push(`  - Note: ${md(m.text(r.note))}`);
    }
    out.push('');
  }
  return out.join('\n');
}
