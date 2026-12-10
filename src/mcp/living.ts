// Keeps people who may still be alive out of MCP tool results, because those results go to an AI provider.
// The rule itself is the shared one in src/shared/living.ts (no death, burial or cremation recorded, and the
// latest possible birth less than 110 years ago; an unknown birth counts as possibly living).
//
// What is withheld:
//   - a possibly-living person anywhere in a result becomes { id, withheld: 'possibly living' }: no name, dates or sex;
//   - facts owned by such a person, and by a family record in which any partner is possibly living, are dropped;
//   - their names are removed from sentences this app wrote (relationship terms, step explanations);
//   - sources and places that only those dropped facts referred to are dropped too.
// What this cannot do: free text written about a deceased person (a note, an obituary transcript) may name
// living relatives. That text is imported as written and is not parsed for names. The tool notice says so.
import type { Db } from '../core/db.ts';
import { index } from '../core/service.ts';
import { possiblyLiving, LIVING_YEARS } from '../shared/living.ts';
import type { ParsedDate, PersonDoc } from '../shared/types.ts';

export const WITHHELD = 'possibly living';
export const PLACEHOLDER = '[possibly living person]';
export const LIVING_RULE = `A person is treated as possibly living when no death, burial or cremation is recorded and their latest possible birth is less than ${LIVING_YEARS} years ago. An unknown or open-ended birth date counts as possibly living: missing evidence is not evidence of death.`;

export interface LivingIndex {
  /** person id -> every recorded name (primary first), for every possibly-living person */
  people: Map<string, string[]>;
  /** family ids with at least one possibly-living partner */
  families: Set<string>;
}

const DEATH_TAGS = new Set(['DEAT', 'BURI', 'CREM']);
const cache = new Map<string, { stamp: string; idx: LivingIndex }>();

/** Possibly-living people and the family records they are partners in, for one dataset. Cached until the dataset is re-imported. */
export function livingIndex(db: Db, datasetId: string, now: Date = new Date()): LivingIndex {
  const base = index(db, datasetId);
  // The answer changes as years pass, so the calendar year is part of the cache key.
  const stamp = `${base.stamp}|${now.getUTCFullYear()}-${now.getUTCMonth()}`;
  const hit = cache.get(datasetId);
  if (hit?.stamp === stamp) return hit.idx;
  const people = new Map<string, string[]>();
  const rows = db.prepare(`
    SELECT id, name, birth_json,
      (SELECT json_group_array(json_extract(n.value, '$.full')) FROM json_each(doc, '$.names') n) AS names,
      (SELECT count(*) FROM json_each(doc, '$.events') e WHERE json_extract(e.value, '$.tag') IN ('DEAT','BURI','CREM')) AS deaths,
      (SELECT count(*) FROM json_each(doc, '$.events') e WHERE json_extract(e.value, '$.tag') = 'BIRT') AS births
    FROM persons WHERE dataset_id = ?`).all(datasetId) as any[];
  for (const r of rows) {
    if (Number(r.deaths) > 0) continue;
    let living: boolean;
    if (Number(r.births) > 1) {
      // Conflicting births: possibly living if any of them allows it.
      const doc = JSON.parse((db.prepare('SELECT doc FROM persons WHERE id = ?').get(r.id) as any).doc) as PersonDoc;
      living = doc.events.filter((e) => e.tag === 'BIRT').some((e) => possiblyLiving({ birth: e.date, deathRecorded: false }, now));
    } else {
      living = possiblyLiving({ birth: typeof r.birth_json === 'string' ? (JSON.parse(r.birth_json) as ParsedDate) : null, deathRecorded: false }, now);
    }
    if (living) people.set(r.id, [...new Set([r.name, ...(JSON.parse(r.names ?? '[]') as unknown[])].filter((n): n is string => typeof n === 'string'))]);
  }
  const families = new Set<string>();
  for (const [id, f] of base.families) if (f.partners.some((p) => people.has(p))) families.add(id);
  const idx = { people, families };
  cache.set(datasetId, { stamp, idx });
  return idx;
}

/** Same test for a document in hand (used by tests and by callers that already hold the record). */
export function docPossiblyLiving(doc: PersonDoc, now: Date = new Date()): boolean {
  if (doc.events.some((e) => DEATH_TAGS.has(e.tag))) return false;
  const births = doc.events.filter((e) => e.tag === 'BIRT');
  if (!births.length) return possiblyLiving({ birth: null, deathRecorded: false }, now);
  return births.some((e) => possiblyLiving({ birth: e.date, deathRecorded: false }, now));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Return a copy of a tool result with possibly-living people withheld.
 * `withheld` counts distinct people replaced plus facts dropped, so the caller can tell the model that something
 * exists but was not sent (rather than letting it conclude the tree has nothing).
 */
export function redact<T>(value: T, idx: LivingIndex): { value: T; people: number; facts: number } {
  const seen = new Set<string>();
  let facts = 0;
  const ownerWithheld = (o: Record<string, unknown>) => typeof o.ownerId === 'string' && (idx.people.has(o.ownerId) || idx.families.has(o.ownerId));
  const DROP = Symbol('drop');

  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const x of v) { const y = walk(x); if (y !== DROP) out.push(y); }
      return out;
    }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o.id === 'string' && idx.people.has(o.id)) { seen.add(o.id); return { id: o.id, withheld: WITHHELD }; }
      if (ownerWithheld(o)) { facts++; return DROP; }
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(o)) {
        // Maps keyed by person or fact id (relationship "people", research-gap "facts").
        const y = walk(x);
        if (y === DROP) continue;
        out[k] = y;
      }
      return out;
    }
    return v;
  };
  // The top level is the tool's own envelope and is never dropped, only its contents.
  let out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(value as Record<string, unknown>)) { const y = walk(x); if (y !== DROP) out[k] = y; }

  // Names of the people just withheld (alternate names too), removed from sentences the service composed around
  // them. A deceased namesake in the same result loses the name in those sentences as well; that errs the safe way.
  const names = [...new Set([...seen].flatMap((id) => idx.people.get(id)!))].filter((n) => n && n.length >= 3 && n !== '(no name given)').sort((a, b) => b.length - a.length);
  if (names.length) {
    const re = new RegExp(names.map(escapeRe).join('|'), 'g');
    const scrub = (v: unknown): unknown => {
      if (typeof v === 'string') return v.replace(re, PLACEHOLDER);
      if (Array.isArray(v)) return v.map(scrub);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, scrub(x)]));
      return v;
    };
    out = scrub(out) as Record<string, unknown>;
  }

  // Lookup tables: keep only the sources and places something that survived still points at.
  if (out && typeof out === 'object' && !Array.isArray(out) && (isRecord(out.sources) || isRecord(out.places))) {
    const used = new Set<string>();
    const collect = (v: unknown, key?: string) => {
      if (Array.isArray(v)) v.forEach((x) => collect(x));
      else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.sourceId === 'string') used.add(o.sourceId);
        if (key === 'place' && typeof o.id === 'string') used.add(o.id);
        for (const [k, x] of Object.entries(o)) collect(x, k);
      }
    };
    for (const [k, x] of Object.entries(out)) if (k !== 'sources' && k !== 'places') collect(x, k);
    for (const k of ['sources', 'places'] as const) {
      if (isRecord(out[k])) out[k] = Object.fromEntries(Object.entries(out[k] as Record<string, unknown>).filter(([id]) => used.has(id)));
    }
  }
  return { value: out as T, people: seen.size, facts };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
