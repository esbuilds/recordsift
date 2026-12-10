// Person story: a short summary assembled only from recorded events. Pure data in, clause segments out,
// so the component can pass every name, place and date through the privacy mask.
// Rules: uncertain dates keep their wording, conflicting records are reported as a count instead of
// picking one, and anything missing is left out (a missing death is never read as "living").
import type { ParsedDate, PersonDetail } from '../api.ts';
import type { Event } from '../../../src/shared/types.ts';

export type Seg =
  | { k: 'text'; v: string }
  | { k: 'date'; d: ParsedDate; prep: boolean }
  | { k: 'place'; raw: string }
  | { k: 'name'; id: string; name: string };
export interface Clause { key: string; eventId: string; segs: Seg[] }

const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
const count = (n: number) => WORDS[n] ?? String(n);
const text = (v: string): Seg => ({ k: 'text', v });
const dated = (e: Event) => !!e.date && e.date.kind !== 'unknown';
const distinct = (xs: string[]) => new Set(xs).size;

function vital(d: PersonDetail, tag: string, verb: string, noun: string): Clause | null {
  const evs = d.person.events.filter((e) => e.tag === tag);
  if (!evs.length) return null;
  const conflict = d.conflicts.some((c) => c.eventIds.includes(evs[0].id));
  if (conflict) {
    const dates = distinct(evs.filter(dated).map((e) => e.date!.label));
    const places = distinct(evs.filter((e) => e.place).map((e) => e.place!.raw));
    const what = dates > 1 ? `${count(dates)} ${noun} dates are recorded` : places > 1 ? `${count(places)} ${noun} places are recorded` : `${count(evs.length)} ${noun} records differ`;
    return { key: tag, eventId: evs[0].id, segs: [text(what)] };
  }
  const e = evs.find((x) => dated(x) || x.place) ?? null;
  if (!e) return null;
  const segs: Seg[] = [text(verb)];
  if (dated(e)) segs.push(text(' '), { k: 'date', d: e.date!, prep: false });
  if (e.place) segs.push(text(' in '), { k: 'place', raw: e.place.raw });
  return { key: tag, eventId: e.id, segs };
}

function marriages(d: PersonDetail): Clause[] {
  const out: { at: number; c: Clause }[] = [];
  for (const f of d.family.partnerships) {
    const evs = f.events.filter((e) => e.tag === 'MARR');
    if (!evs.length) continue;
    const partner = f.partners[0] ?? null;
    const who: Seg[] = partner ? [text(' '), { k: 'name', id: partner.id, name: partner.name }] : [];
    const dates = distinct(evs.filter(dated).map((e) => e.date!.label));
    const first = evs.find(dated) ?? evs[0];
    const at = first.date?.lo ?? first.date?.hi ?? 9e9;
    if (dates > 1) {
      out.push({ at, c: { key: f.familyId, eventId: evs[0].id, segs: [text(`${count(dates)} marriage dates`), ...(partner ? [text(' with'), ...who] : []), text(' are recorded')] } });
      continue;
    }
    if (!partner && !dated(first)) continue;
    const segs: Seg[] = [text('Married'), ...who];
    if (dated(first)) segs.push(text(' '), { k: 'date', d: first.date!, prep: true });
    out.push({ at, c: { key: f.familyId, eventId: first.id, segs } });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.c);
}

export function buildStory(d: PersonDetail): Clause[] {
  return [vital(d, 'BIRT', 'Born', 'birth'), ...marriages(d), vital(d, 'DEAT', 'Died', 'death')].filter((c): c is Clause => c !== null);
}

/** Sentence wording for a date. `label` is the already masked label, so day and month never leak. */
export function datePhrase(d: ParsedDate, label: string, prep: boolean, masked: boolean): string {
  if (d.kind === 'unparsed') return masked ? 'on a date that is hidden' : `on a date written as "${d.raw}"`;
  const q = /^(calculated|estimated|interpreted as) (.+)$/.exec(label);
  if (q) return `about ${q[2]} (${q[1].replace(' as', '')})`;
  if (d.kind !== 'exact' || !prep) return label;
  return /^\d{1,2} [A-Za-z]/.test(label) ? `on ${label}` : `in ${label}`;
}
