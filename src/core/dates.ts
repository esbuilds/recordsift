import type { DatePoint, ParsedDate } from '../shared/types.ts';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// Month words seen in real exports that are not GEDCOM: other languages and abbreviations. Matched after
// upper-casing and stripping accents. Each use is recorded in the date's note; GEDCOM codes win.
const OTHER_MONTHS: Record<string, number> = Object.fromEntries(([
  [1, 'ENE ENERO GEN GENNAIO JANV JANVIER JANUAR JANEIRO'], [2, 'FEBRERO FEBBRAIO FEVR FEVRIER FEBRUAR FEV FEVEREIRO'],
  [3, 'MARZO MARS MARZ MRZ MARCO'], [4, 'ABR ABRIL APRILE AVR AVRIL'], [5, 'MAYO MAG MAGGIO MAI MAIO'],
  [6, 'JUNIO GIU GIUGNO JUIN JUNI JUNHO'], [7, 'JULIO LUG LUGLIO JUIL JUILLET JULI JULHO'], [8, 'AGO AGOSTO AOUT'],
  [9, 'SEPT SEPTIEMBRE SETIEMBRE SET SETTEMBRE SEPTEMBRE SETEMBRO'], [10, 'OCTUBRE OTT OTTOBRE OCTOBRE OKT OKTOBER OUT OUTUBRO'],
  [11, 'NOVIEMBRE NOVEMBRE NOVEMBRO'], [12, 'DIC DICIEMBRE DICEMBRE DECEMBRE DEZ DEZEMBER DEZEMBRO'],
] as const).flatMap(([m, words]) => words.split(' ').map((w) => [w, m])));
const fold = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '');
/** 1-12, or 0 when the token is not a month. `note` is set for non-GEDCOM month words. */
function monthOf(tok: string): { m: number; note?: string } {
  const i = tok.length === 3 ? MONTHS.indexOf(tok) : FULL_MONTHS.indexOf(tok);
  if (i >= 0) return { m: i + 1 };
  const o = OTHER_MONTHS[fold(tok)];
  return o ? { m: o, note: `month "${tok.toLowerCase()}" read as ${MONTH_NAMES[o - 1]}` } : { m: 0 };
}
const FULL_MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Non-standard spellings seen in real exports. Interpreted, and the interpretation is noted on the date.
const ALIASES: Record<string, string> = {
  ABOUT: 'ABT', CIRCA: 'ABT', CA: 'ABT', C: 'ABT', APPROX: 'ABT',
  BEFORE: 'BEF', AFTER: 'AFT', BETWEEN: 'BET', CALCULATED: 'CAL', ESTIMATED: 'EST',
};

const unknown = (raw: string): ParsedDate => ({ kind: 'unknown', raw, lo: null, hi: null, label: 'unknown' });
const unparsed = (raw: string, note?: string, phrase?: string, calendar?: string): ParsedDate => ({
  kind: 'unparsed', raw, lo: null, hi: null, label: `"${raw}" (not interpreted)`, note, phrase, ...(calendar ? { calendar } : {}),
});

function daysIn(y: number, m: number) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** [lo, hi) bounds of a calendar point as decimal years. */
export function pointBounds(p: DatePoint): [number, number] {
  if (p.m === undefined) return [p.y, p.y + 1];
  if (p.d === undefined) return [p.y + (p.m - 1) / 12, p.y + p.m / 12];
  const start = Date.UTC(p.y, 0, 1);
  const yearLen = Date.UTC(p.y + 1, 0, 1) - start;
  const lo = p.y + (Date.UTC(p.y, p.m - 1, p.d) - start) / yearLen;
  return [lo, lo + 86400000 / yearLen];
}

export function formatPoint(p: DatePoint): string {
  if (p.m === undefined) return String(p.y);
  if (p.d === undefined) return `${MONTH_NAMES[p.m - 1]} ${p.y}`;
  return `${p.d} ${MONTH_NAMES[p.m - 1]} ${p.y}`;
}

// ---- Julian calendar. A Julian date is converted through its Julian Day Number so lo/hi are Gregorian
// (proleptic) decimal years and Julian dates sort and plot with everything else. The date as written is kept.
const julianLeap = (y: number) => y % 4 === 0;
function daysInJulian(y: number, m: number) {
  return m === 2 ? (julianLeap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
}
function julianToJdn(y: number, m: number, d: number) {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - 32083;
}
function jdnToGregorian(jdn: number): Required<DatePoint> {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return { y: 100 * b + d - 4800 + Math.floor(m / 10), m: m + 3 - 12 * Math.floor(m / 10), d: e - Math.floor((153 * m + 2) / 5) + 1 };
}
/** Gregorian calendar date of a Julian calendar day. Exported for tests. */
export function julianToGregorian(y: number, m: number, d: number): Required<DatePoint> {
  return jdnToGregorian(julianToJdn(y, m, d));
}
/** [lo, hi) Gregorian decimal-year bounds of a Julian point at day, month or year precision. */
function julianBounds(p: DatePoint): { bounds: [number, number]; first: Required<DatePoint>; last: Required<DatePoint> } {
  const firstM = p.m ?? 1, lastM = p.m ?? 12;
  const first = julianToGregorian(p.y, firstM, p.d ?? 1);
  const last = julianToGregorian(p.y, lastM, p.d ?? daysInJulian(p.y, lastM));
  return { bounds: [pointBounds(first)[0], pointBounds(last)[1]], first, last };
}

export const JULIAN_NOTE = 'Julian date, converted';

// ---- Hebrew and French Republican calendars. Both are converted through the Julian Day Number, like Julian
// dates: lo/hi are Gregorian decimal years, the label keeps the date as written and names the calendar.
function gregorianToJdn(y: number, m: number, d: number) {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}

interface AltMonth { code: string; name: string; days: number }
interface AltCalendar {
  title: string; // used in labels and notes
  /** Reason the year cannot be converted, or null. */
  yearProblem(y: number): string | null;
  newYear(y: number): number; // JDN of the first day of the year
  months(y: number): AltMonth[]; // in calendar order from the new year
  /** Reason a month code is not valid in that year, when it is a known code. */
  monthProblem?(code: string, y: number): string | null;
  monthNote?(code: string, y: number): string | null;
  formatYear(y: number): string;
  dayNote?: string;
}

// Hebrew calendar arithmetic after Dershowitz and Reingold, "Calendrical Calculations" (molad of Tishrei plus
// the four postponement rules). Checked in tests/calendars.test.ts against known new years and festivals.
const HEBREW_EPOCH_JDN = 347998; // 1 Tishrei AM 1
const hebrewLeap = (y: number) => (7 * y + 1) % 19 < 7;
function hebrewElapsedDays(y: number) {
  const months = Math.floor((235 * y - 234) / 19);
  const parts = 12084 + 13753 * months;
  const day = 29 * months + Math.floor(parts / 25920);
  return (3 * (day + 1)) % 7 < 3 ? day + 1 : day;
}
function hebrewNewYear(y: number) {
  const last = hebrewElapsedDays(y - 1), present = hebrewElapsedDays(y), next = hebrewElapsedDays(y + 1);
  const delay = next - present === 356 ? 2 : present - last === 382 ? 1 : 0;
  return HEBREW_EPOCH_JDN + present + delay;
}
const HEBREW: AltCalendar = {
  title: 'Hebrew',
  yearProblem: (y) => (y < 3762 ? 'Hebrew years before 1 CE are not converted' : null),
  newYear: hebrewNewYear,
  months(y) {
    const len = hebrewNewYear(y + 1) - hebrewNewYear(y); // 353, 354, 355, 383, 384 or 385
    const leap = hebrewLeap(y);
    return [
      { code: 'TSH', name: 'Tishrei', days: 30 }, { code: 'CSH', name: 'Cheshvan', days: len % 10 === 5 ? 30 : 29 },
      { code: 'KSL', name: 'Kislev', days: len % 10 === 3 ? 29 : 30 }, { code: 'TVT', name: 'Tevet', days: 29 },
      { code: 'SHV', name: 'Shevat', days: 30 },
      ...(leap ? [{ code: 'ADR', name: 'Adar I', days: 30 }, { code: 'ADS', name: 'Adar II', days: 29 }] : [{ code: 'ADR', name: 'Adar', days: 29 }]),
      { code: 'NSN', name: 'Nisan', days: 30 }, { code: 'IYR', name: 'Iyar', days: 29 }, { code: 'SVN', name: 'Sivan', days: 30 },
      { code: 'TMZ', name: 'Tammuz', days: 29 }, { code: 'AAV', name: 'Av', days: 30 }, { code: 'ELL', name: 'Elul', days: 29 },
    ];
  },
  // ADS in a year with one Adar could mean that Adar or a wrong year. It is not guessed.
  monthProblem: (code, y) => (code === 'ADS' && !hebrewLeap(y) ? `ADS (Adar II) does not exist in ${y}, which is not a Hebrew leap year; kept as written` : null),
  monthNote: (code, y) => (code === 'ADR' && hebrewLeap(y) ? `${y} is a Hebrew leap year; ADR read as Adar I, as GEDCOM defines it` : null),
  formatYear: String,
  dayNote: 'the Hebrew day begins at sunset the evening before',
};

// French Republican calendar. New year fell on the autumn equinox in Paris, which gave leap years 3, 7 and 11
// while the calendar was in force (22 Sep 1792 to 31 Dec 1805, years 1 to 14). The rule for later years was
// never settled, so they are not converted.
const FRENCH_EPOCH_JDN = gregorianToJdn(1792, 9, 22); // 1 Vendémiaire an 1
const FRENCH_LEAP = [3, 7, 11];
const FRENCH_MONTHS = [
  ['VEND', 'Vendémiaire'], ['BRUM', 'Brumaire'], ['FRIM', 'Frimaire'], ['NIVO', 'Nivôse'], ['PLUV', 'Pluviôse'], ['VENT', 'Ventôse'],
  ['GERM', 'Germinal'], ['FLOR', 'Floréal'], ['PRAI', 'Prairial'], ['MESS', 'Messidor'], ['THER', 'Thermidor'], ['FRUC', 'Fructidor'],
];
const FRENCH: AltCalendar = {
  title: 'French Republican',
  yearProblem: (y) => (y < 1 || y > 14 ? 'French Republican years after 14 are not converted (the calendar ended in year 14 and its later leap years were never settled)' : null),
  newYear: (y) => FRENCH_EPOCH_JDN + 365 * (y - 1) + FRENCH_LEAP.filter((l) => l < y).length,
  months: (y) => [...FRENCH_MONTHS.map(([code, name]) => ({ code, name, days: 30 })), { code: 'COMP', name: 'complementary days', days: FRENCH_LEAP.includes(y) ? 6 : 5 }],
  formatYear: (y) => `year ${y}`,
};
const ALT_CALENDARS: Record<string, AltCalendar> = { HEBREW, FRENCH_R: FRENCH };

/** Gregorian date of a Hebrew calendar day. Month is the GEDCOM code (TSH, CSH ... ELL). Exported for tests. */
export function hebrewToGregorian(y: number, month: string, d: number): Required<DatePoint> | null {
  const r = altPoint(HEBREW, 'HEBREW', [String(d), month, String(y)]);
  return 'error' in r ? null : r.first;
}
/** Gregorian date of a French Republican day. Month is the GEDCOM code (VEND ... FRUC, COMP). Exported for tests. */
export function frenchToGregorian(y: number, month: string, d: number): Required<DatePoint> | null {
  const r = altPoint(FRENCH, 'FRENCH_R', [String(d), month, String(y)]);
  return 'error' in r ? null : r.first;
}

function altPoint(cal: AltCalendar, calendar: string, tokens: string[]): (PointOk & { first: Required<DatePoint> }) | { error: string; calendar: string } {
  const err = (error: string) => ({ error, calendar });
  if (tokens.length < 1 || tokens.length > 3) return err('unexpected date shape');
  const yearTok = tokens[tokens.length - 1];
  if (!/^\d{1,4}$/.test(yearTok)) return err('year not recognised');
  const y = Number(yearTok);
  const yearProblem = cal.yearProblem(y);
  if (yearProblem) return err(yearProblem);
  const months = cal.months(y);
  let firstJdn = cal.newYear(y);
  let lastJdn = cal.newYear(y + 1) - 1;
  let written = cal.formatYear(y);
  const notes: string[] = [];
  if (tokens.length >= 2) {
    const code = tokens[tokens.length - 2];
    const problem = cal.monthProblem?.(code, y);
    if (problem) return err(problem);
    const mi = months.findIndex((m) => m.code === code);
    if (mi < 0) return err(`month not recognised in the ${cal.title} calendar`);
    const monthNote = cal.monthNote?.(code, y);
    if (monthNote) notes.push(monthNote);
    firstJdn += months.slice(0, mi).reduce((n, m) => n + m.days, 0);
    lastJdn = firstJdn + months[mi].days - 1;
    written = `${months[mi].name} ${written}`;
    if (tokens.length === 3) {
      const d = Number(tokens[0]);
      if (!/^\d{1,2}$/.test(tokens[0]) || d < 1 || d > months[mi].days) return err('day not valid for month');
      firstJdn += d - 1;
      lastJdn = firstJdn;
      written = `${d} ${written}`;
    }
  }
  const first = jdnToGregorian(firstJdn), last = jdnToGregorian(lastJdn);
  const day = tokens.length === 3;
  notes.unshift(day
    ? `${cal.title} date, converted (Gregorian ${formatPoint(first)}${cal.dayNote ? `; ${cal.dayNote}` : ''})`
    : `${cal.title} date, converted (Gregorian ${formatPoint(first)} to ${formatPoint(last)})`);
  // The points are Gregorian so that every consumer of start/end reads a Gregorian year. The date as written is in raw and label.
  const trim = (p: Required<DatePoint>): DatePoint => (day ? p : tokens.length === 2 ? { y: p.y, m: p.m } : { y: p.y });
  return {
    point: trim(first), endPoint: trim(last), first, bounds: [pointBounds(first)[0], pointBounds(last)[1]],
    label: `${written} (${cal.title})`, calendar, note: notes.join('; '),
  };
}

type PointOk = { point: DatePoint; endPoint?: DatePoint; bounds: [number, number]; label: string; calendar?: string; note?: string };
type PointResult = PointOk | { error: string; calendar?: string };

function parsePoint(tokens: string[]): PointResult {
  let calendar: string | undefined;
  const notes: string[] = [];
  if (tokens[0]?.startsWith('@#D')) calendar = tokens.shift()!.replace(/^@#D|@$/g, '');
  // GEDCOM 7 calendar names appear without escapes
  else if (['GREGORIAN', 'JULIAN', 'HEBREW', 'FRENCH_R'].includes(tokens[0] ?? '')) calendar = tokens.shift()!;
  if (tokens.includes('BC') || tokens.includes('B.C.') || tokens.includes('BCE')) return { error: 'B.C. dates are not converted', calendar };
  if (calendar && ALT_CALENDARS[calendar]) return altPoint(ALT_CALENDARS[calendar], calendar, tokens);
  if (calendar && calendar !== 'JULIAN' && calendar !== 'GREGORIAN') return { error: `calendar ${calendar} is preserved but not converted`, calendar };
  const julian = calendar === 'JULIAN';
  const dim = julian ? daysInJulian : daysIn;
  const done = (point: DatePoint): PointOk => {
    if (!julian) return { point, bounds: pointBounds(point), label: formatPoint(point), calendar, note: notes.join('; ') || undefined };
    const j = julianBounds(point);
    notes.push(point.d !== undefined ? `${JULIAN_NOTE} (Gregorian ${formatPoint(j.first)})` : `${JULIAN_NOTE} (Gregorian ${formatPoint(j.first)} to ${formatPoint(j.last)})`);
    return { point, bounds: j.bounds, label: `${formatPoint(point)} (Julian)`, calendar, note: notes.join('; ') };
  };

  // ISO yyyy-mm-dd, not GEDCOM but common in hand-edited files
  if (tokens.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(tokens[0])) {
    const [y, m, d] = tokens[0].split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > dim(y, m)) return { error: 'invalid ISO date' };
    notes.push('ISO date format interpreted');
    return done({ y, m, d });
  }
  if (tokens.length < 1 || tokens.length > 3) return { error: 'unexpected date shape' };
  // "Feb 14 1902": month-day-year order, common in US-entered data.
  if (tokens.length === 3 && monthOf(tokens[0]).m && /^\d{1,2}$/.test(tokens[1])) {
    [tokens[0], tokens[1]] = [tokens[1], tokens[0]];
    notes.push('month-day-year order read as day month year');
  }
  const yearTok = tokens[tokens.length - 1];
  const ym = /^(\d{1,4})(?:\/(\d{1,2}))?$/.exec(yearTok);
  if (!ym) return { error: 'year not recognised' };
  let y = Number(ym[1]);
  if (ym[2]) {
    // dual dating 1750/51: the later (new style) year is used for computation
    const tail = ym[2];
    const written = y;
    y = Number(String(y).slice(0, String(y).length - tail.length) + tail);
    if (y <= written) y += 10 ** tail.length; // 1699/00 is 1700, not 1600
    notes.push(`dual year ${yearTok} computed as ${y}`);
  }
  if (y === 0) return { error: 'year 0 does not exist in the Gregorian or Julian calendar' };
  if (y < 100) notes.push(`year ${y} is very early; check it is not a two-digit year`);
  const point: DatePoint = { y };
  if (tokens.length >= 2) {
    const mo = monthOf(tokens[tokens.length - 2]);
    if (!mo.m) return { error: 'month not recognised' };
    if (mo.note) notes.push(mo.note);
    point.m = mo.m;
  }
  if (tokens.length === 3) {
    const d = Number(tokens[0]);
    if (!Number.isInteger(d) || d < 1 || d > dim(y, point.m!)) return { error: 'day not valid for month' };
    point.d = d;
  }
  return done(point);
}

/** Parse a GEDCOM 5.5.1 / 7.0 date value. Never throws; anything unrecognised becomes kind 'unparsed' with raw kept. */
export function parseDate(input: string | undefined | null): ParsedDate {
  const raw = (input ?? '').trim();
  if (!raw) return unknown(raw);
  // Words that say the date is unknown are recorded as unknown, not as something we failed to read.
  if (/^(unknown|unk|not known|desconocido|inconnu|unbekannt|\?+)$/i.test(raw)) return { ...unknown(raw), note: 'stated as unknown in the file' };

  // INT date (phrase)  and  (phrase)
  const phraseMatch = /^(?:INT\s+(.*?)\s*)?\((.*)\)$/i.exec(raw);
  if (phraseMatch && !phraseMatch[1]) return { ...unparsed(raw, 'date phrase only', phraseMatch[2]) };
  let body = phraseMatch?.[1] ? `INT ${phraseMatch[1]}` : raw;
  const phrase = phraseMatch?.[2];
  const pre: string[] = [];
  // "1890 - 1895": a hyphenated year range, read as BET ... AND ...
  const hy = /^(\d{3,4})\s*-\s*(\d{3,4})$/.exec(body);
  if (hy) { body = `BET ${hy[1]} AND ${hy[2]}`; pre.push('hyphenated year range read as between'); }
  // "14Feb1902": letters and digits run together.
  if (!body.includes('@')) {
    const spaced = body.replace(/(\d)(\p{L})/gu, '$1 $2').replace(/(\p{L})(\d)/gu, '$1 $2');
    if (spaced !== body) { body = spaced; pre.push('missing spaces added'); }
  }

  const tokens = body.toUpperCase().replace(/@#D([A-Z]+)(?:[ _]([A-Z]+))?@/g, (_m, a, b) => ` @#D${a}${b ? `_${b}` : ''}@ `).replace(/(?<=[A-Z])\./g, '').split(/[\s,]+/).filter(Boolean);
  let note: string | undefined = pre.length ? pre.join('; ') : undefined;
  if (ALIASES[tokens[0]]) {
    note = [note, `"${tokens[0]}" interpreted as ${ALIASES[tokens[0]]}`].filter(Boolean).join('; ');
    tokens[0] = ALIASES[tokens[0]];
  }
  const head = tokens[0];

  const one = (rest: string[]) => parsePoint(rest);
  const fail = (r: PointResult) => unparsed(raw, 'error' in r ? r.error : undefined, undefined, r.calendar);
  const withNotes = (d: ParsedDate, ...rs: PointResult[]): ParsedDate => {
    const notes = [...new Set([note, ...rs.map((r) => ('note' in r ? r.note : undefined))].filter(Boolean))];
    const calendar = rs.map((r) => ('calendar' in r ? r.calendar : undefined)).find(Boolean);
    const out = calendar ? { ...d, calendar } : d;
    return notes.length ? { ...out, note: notes.join('; ') } : out;
  };

  if (['ABT', 'CAL', 'EST', 'INT'].includes(head)) {
    const r = one(tokens.slice(1));
    if ('error' in r) return fail(r);
    const [lo, hi] = r.bounds;
    const word = { ABT: 'about', CAL: 'calculated', EST: 'estimated', INT: 'interpreted as' }[head];
    // INT is someone's interpretation of a date phrase, so it is uncertain like ABT/CAL/EST; the phrase is kept.
    const kind = 'approximate';
    return withNotes({ kind, raw, qualifier: head, start: r.point, lo, hi, label: `${word} ${r.label}`, phrase }, r);
  }
  if (head === 'BEF' || head === 'AFT') {
    const r = one(tokens.slice(1));
    if ('error' in r) return fail(r);
    const [lo, hi] = r.bounds;
    return head === 'BEF'
      ? withNotes({ kind: 'before', raw, qualifier: head, end: r.point, lo: null, hi: lo, label: `before ${r.label}` }, r)
      : withNotes({ kind: 'after', raw, qualifier: head, start: r.point, lo: hi, hi: null, label: `after ${r.label}` }, r);
  }
  if (head === 'BET') {
    const and = tokens.indexOf('AND');
    if (and < 0) return unparsed(raw, 'BET without AND');
    const a = one(tokens.slice(1, and));
    const b = one(tokens.slice(and + 1));
    if ('error' in a) return fail(a);
    if ('error' in b) return fail(b);
    const lo = a.bounds[0];
    const hi = b.bounds[1];
    if (hi < lo || b.bounds[1] <= a.bounds[0]) return unparsed(raw, 'range end precedes start');
    return withNotes({ kind: 'range', raw, qualifier: 'BET', start: a.point, end: b.endPoint ?? b.point, lo, hi, label: `between ${a.label} and ${b.label}` }, a, b);
  }
  if (head === 'FROM' || head === 'TO') {
    const to = tokens.indexOf('TO', head === 'FROM' ? 1 : 0);
    const fromToks = head === 'FROM' ? tokens.slice(1, to < 0 ? undefined : to) : [];
    const toToks = to >= 0 ? tokens.slice(to + 1) : [];
    const a = fromToks.length ? one(fromToks) : null;
    const b = toToks.length ? one(toToks) : null;
    if (a && 'error' in a) return fail(a);
    if (b && 'error' in b) return fail(b);
    const ao = a && 'point' in a ? a : undefined;
    const bo = b && 'point' in b ? b : undefined;
    if (!ao && !bo) return unparsed(raw, 'period without a date');
    const lo = ao ? ao.bounds[0] : null;
    const hi = bo ? bo.bounds[1] : null;
    if (lo !== null && hi !== null && hi < lo) return unparsed(raw, 'period end precedes start');
    const label = ao && bo ? `from ${ao.label} to ${bo.label}` : ao ? `from ${ao.label}` : `to ${bo!.label}`;
    return withNotes({ kind: 'period', raw, qualifier: head, start: ao?.point, end: bo?.endPoint ?? bo?.point, lo, hi, label }, ...([a, b].filter(Boolean) as PointResult[]));
  }
  const r = one(tokens);
  if ('error' in r) return fail(r);
  const [lo, hi] = r.bounds;
  return withNotes({ kind: 'exact', raw, start: r.point, lo, hi, label: r.label }, r);
}

/** Single representative year for sorting. Null when the date gives nothing to sort by. */
export function sortYear(d: ParsedDate | null | undefined): number | null {
  if (!d) return null;
  if (d.lo !== null && d.hi !== null) return (d.lo + d.hi) / 2;
  return d.lo ?? d.hi;
}

/** Tolerance, in years, applied by research rules to approximate dates. Documented in docs/ARCHITECTURE.md. */
export const APPROX_TOLERANCE = 10;

/** Widest interval the statement plausibly allows, used by research checks so approximate dates are never treated as exact. */
export function looseBounds(d: ParsedDate | null | undefined): [number | null, number | null] {
  if (!d) return [null, null];
  if (d.kind === 'approximate') return [d.lo === null ? null : d.lo - APPROX_TOLERANCE, d.hi === null ? null : d.hi + APPROX_TOLERANCE];
  return [d.lo, d.hi];
}
