// Pure privacy mask (no React), so it can be unit tested. See privacy.tsx for the context and components.
// Three protection levels:
//   'off'    nothing is changed
//   'living' possibly-living people (src/shared/living.ts) become "Living person" with no dates, places or text.
//            This is the default for everything that leaves the app: exports, share images, printed pages.
//   'all'    the screenshot Privacy mode: every name and place is replaced by a stable tag, dates keep the year only.
// A name carries its person, so `m.name(p)` hides a living person by itself. A date or a place does not say whose
// it is, so anything that belongs to one person is rendered through `m.of(person)`, which returns the same set of
// functions and blanks them when that person is hidden.
import type { ParsedDate, PersonRef } from '../../src/shared/types.ts';
import { possiblyLiving } from '../../src/shared/living.ts';

export type Protection = 'off' | 'living' | 'all';
export const LIVING_NAME = 'Living person';

/** What the living rule needs to know about one person. A PersonRef fits; so does a full person record. */
export interface LifeSubject {
  id: string;
  birth?: ParsedDate | null;
  death?: ParsedDate | null;
  /** true when any death, burial or cremation event exists, dated or not. When absent, a dated death stands in for it. */
  deathRecorded?: boolean;
  /** the shared rule's answer from the whole record; when absent, birth and death alone decide, which hides more, never less */
  possiblyLiving?: boolean;
}

/** The shared rule's answer when the reference carries it, otherwise the same rule applied to whatever life facts are at hand. */
export const isPossiblyLiving = (p: LifeSubject, now: Date = new Date()) =>
  p.possiblyLiving ?? possiblyLiving({ events: [{ tag: 'BIRT', date: p.birth ?? null }, ...(p.deathRecorded ?? !!p.death ? [{ tag: 'DEAT', date: p.death ?? null }] : [])] }, now);

/** Life facts by person id, so the mask can decide about a person it is only given an id and a name for. */
export interface LifeIndex {
  add: (people: Iterable<LifeSubject>) => LifeIndex;
  has: (id: string) => boolean;
  /** Unknown ids count as living: missing evidence is not evidence of death. */
  living: (id: string) => boolean;
  count: () => { people: number; living: number };
}
export function lifeIndex(people: Iterable<LifeSubject> = [], now: Date = new Date()): LifeIndex {
  const map = new Map<string, boolean>();
  const self: LifeIndex = {
    add: (more) => {
      // An answer from the full record wins over a thinner reference to the same person.
      for (const p of more) if (!(map.get(p.id) === false && p.possiblyLiving === undefined && p.deathRecorded === undefined)) map.set(p.id, isPossiblyLiving(p, now));
      return self;
    },
    has: (id) => map.has(id),
    living: (id) => map.get(id) ?? true,
    count: () => ({ people: map.size, living: [...map.values()].filter(Boolean).length }),
  };
  return self.add(people);
}

const tag = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  // Six base-36 digits from the low end: the leading digit of a 32-bit value is skewed, the low ones are not.
  return (h >>> 0).toString(36).padStart(7, '0').slice(-6).toUpperCase();
};

const hasLife = (p: object): p is LifeSubject => 'birth' in p || 'death' in p || 'deathRecorded' in p || 'possiblyLiving' in p;

/**
 * `protection` is a level, or the older boolean (true = 'all'). `life` supplies life facts for the 'living' level;
 * people it does not know are judged from the fields they carry, and treated as living when they carry none.
 */
export function makeMask(protection: boolean | Protection = false, life: LifeIndex = lifeIndex()) {
  const mode: Protection = protection === true ? 'all' : protection === false ? 'off' : protection;
  const on = mode === 'all';
  const living = (p: { id: string } | null | undefined): boolean => !!p && (life.has(p.id) ? life.living(p.id) : hasLife(p) ? isPossiblyLiving(p) : true);
  /** true when this person is possibly living and the level replaces them with "Living person" */
  const hidden = (p: { id: string } | null | undefined): boolean => mode === 'living' && living(p);
  // Day and month identify people; privacy mode keeps the year only. Covers Gregorian/Julian month abbreviations
  // and the Hebrew and French Republican month names that converted dates are labelled with.
  const MONTHS = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Tishrei|Cheshvan|Kislev|Tevet|Shevat|Adar II|Adar I|Adar|Nisan|Iyar|Sivan|Tammuz|Av|Elul|Vendémiaire|Brumaire|Frimaire|Nivôse|Pluviôse|Ventôse|Germinal|Floréal|Prairial|Messidor|Thermidor|Fructidor|complementary days';
  const MONTH_RE = new RegExp(`(?<![\\p{L}])(\\d{1,2} )?(${MONTHS}) (?=(\\d|year |an ))`, 'gu');
  const dateLabel = (label: string) => (on ? label.replace(MONTH_RE, '') : label);
  const date = (d: ParsedDate | null | undefined) => {
    if (!d || d.kind === 'unknown') return 'unknown';
    if (d.kind === 'unparsed') return on ? 'date as written (hidden)' : d.label;
    return dateLabel(d.label);
  };
  /** Compact form for tight spaces (graph cards). Keeps the uncertainty marker, drops wording. */
  const short = (d: ParsedDate | null | undefined) => {
    if (!d || d.kind === 'unknown') return '?';
    const y = (p?: { y: number }) => (p ? String(p.y) : '?');
    switch (d.kind) {
      case 'approximate': return `c. ${y(d.start)}`;
      case 'before': return `bef. ${y(d.end)}`;
      case 'after': return `aft. ${y(d.start)}`;
      case 'range': return `${y(d.start)}-${y(d.end)}`;
      case 'period': return `${y(d.start)}-${y(d.end)}`;
      case 'unparsed': return 'as written';
      default: return y(d.start);
    }
  };
  const base = {
    on,
    mode,
    /** true on the mask `of()` returns for a possibly-living person: dates, places and text come back empty */
    blank: false,
    /** true when the person is possibly living and this level hides them */
    hidden,
    short,
    name: (p: { id: string; name: string } | null | undefined) => (!p ? 'unknown' : on ? `Person ${tag(p.id)}` : hidden(p) ? LIVING_NAME : p.name),
    nameText: (id: string, name: string) => (on ? `Person ${tag(id)}` : hidden({ id }) ? LIVING_NAME : name),
    place: (raw: string | null | undefined) => (!raw ? '' : on ? `Place ${tag(raw)}` : raw),
    text: (t: string | null | undefined) => (!t ? '' : on ? '[hidden in privacy mode]' : t),
    /** Event label. EVEN/FACT labels come from the file's free-text TYPE, so they are masked like any imported text. */
    event: (e: { tag: string; label: string }) => (on && (e.tag === 'EVEN' || e.tag === 'FACT') ? (e.tag === 'FACT' ? 'Fact (type hidden)' : 'Event (type hidden)') : e.label),
    date,
    dateLabel,
    life: (p: Pick<PersonRef, 'birth' | 'death'>) => `b. ${date(p.birth)}, d. ${p.death ? date(p.death) : 'not recorded'}`,
  };
  /** The same functions for a possibly-living person under 'living' or 'all': only the name function still answers. */
  const blank: typeof base = {
    ...base,
    blank: true,
    short: () => '',
    place: () => '',
    text: () => '',
    event: (e) => (e.tag === 'EVEN' || e.tag === 'FACT' ? '' : e.label),
    date: () => '',
    dateLabel: () => '',
    life: () => 'dates hidden',
  };
  return {
    ...base,
    /**
     * Mask for the dates, places and text that belong to one person. Use it for every per-person value in an export.
     * "Mask everyone" keeps years for the dead (as on screen) but gives nothing for someone who may be living.
     */
    of: (p: { id: string } | null | undefined): typeof base => (mode !== 'off' && living(p) ? blank : base),
  };
}
export type Mask = ReturnType<typeof makeMask>;
export type PersonMask = ReturnType<Mask['of']>;

export const PROTECTION_LABEL: Record<Protection, string> = { off: 'Off', living: 'Hide living people', all: 'Mask everyone' };
/** Short statement of what a level did, for previews and for the artifact itself. Empty when nothing is hidden. */
export const PROTECTION_NOTE: Record<Protection, string> = { off: '', living: 'Living people hidden', all: 'Names and places masked' };
