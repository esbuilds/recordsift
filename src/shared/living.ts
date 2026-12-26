// Who might still be alive. Used to hide living people in exports, share images and AI tool results.
// This is the only statement of the rule. livingAmong() in src/core/service.ts gathers a person's facts for it, and
// the app, the browser build, the research to-do list and the MCP server all take their answer from there.
//
// A person is treated as possibly living unless one of these holds:
//   1. A death, burial or cremation is recorded, dated or not.
//   2. A birth is dated, and the latest birth it allows is at least 110 years ago (the common genealogy convention,
//      also used by FamilySearch). With several dated births, every one of them has to be that old. An event of theirs
//      more than 110 years after the birth (born 1850, living somewhere in 1995) means one date is wrong, so it withholds.
//   3. No birth is dated, but the person took part in a dated event that old. A marriage in 1850 means a birth before 1839.
//      Birth is inferred only when nothing disagrees: every other dated event of theirs, and every dated birth of a
//      parent, partner or child, has to be that old too, and a parent has to be old enough for the event. One recent date, or one that gives no latest year
//      ("after 1850", "from 1850", unreadable text), keeps the person withheld.
// Naming a living person is the worse mistake, so anything vague, conflicting or missing counts as possibly living.
import type { ParsedDate } from './types.ts';
import { looseBounds } from '../core/dates.ts';

export const LIVING_YEARS = 110;
/** Nobody is taken to have married or had a child younger than this. The parent-age research check uses the same figure. */
const MIN_ADULT_AGE = 12;
/** A year below this is more likely a shortened one ("12 MAY 50" for 1950) than a real one, so it proves nothing. */
const MIN_YEAR = 1000;

const DEATH_TAGS = new Set(['DEAT', 'BURI', 'CREM']);
/**
 * Events a person has to be born for, on the date given. Left out because the date can be about someone or something
 * else: PROB, WILL, PROP, TITL, NATI, RELI, DSCR and the free-form FACT and EVEN. Those still count against an inference.
 */
const PRESENT_TAGS = new Set([
  'CHR', 'BAPM', 'BLES', 'ADOP', 'BARM', 'BASM', 'CONF', 'FCOM', 'CHRA', 'ORDN', 'GRAD', 'EDUC', 'OCCU', 'RETI', 'RESI', 'CENS', 'EMIG', 'IMMI', 'NATU',
  'MARR', 'MARB', 'MARC', 'MARL', 'MARS', 'ENGA', 'DIV', 'DIVF', 'ANUL',
]);

export interface LifeEvent { tag: string; date: ParsedDate | null }
export interface LifeFacts {
  /** the person's own events, plus those of every family record they are a partner in */
  events: LifeEvent[];
  /** birth dates recorded for close relatives; only used to contradict an inferred birth */
  parentBirths?: (ParsedDate | null)[];
  partnerAndChildBirths?: (ParsedDate | null)[];
}

/** An empty or "unknown" date says nothing. Text that could not be read does say something, just not what. */
const isDated = (d: ParsedDate | null): d is ParsedDate => !!d && d.kind !== 'unknown';
export const hasDeath = (own: LifeEvent[]) => own.some((e) => DEATH_TAGS.has(e.tag));
/** With no dated birth, the answer also depends on close relatives. */
export const hasDatedBirth = (own: LifeEvent[]) => own.some((e) => e.tag === 'BIRT' && isDated(e.date));

export function possiblyLiving(p: LifeFacts, now: Date = new Date()): boolean {
  if (hasDeath(p.events)) return false;
  const year = now.getUTCFullYear() + (now.getUTCMonth() + 1) / 12;
  // The latest year the date allows, so an uncertain date errs towards "possibly living". Approximate dates are
  // widened by the same tolerance the research checks use (ABT 1915 may be 1925).
  const longAgo = (d: ParsedDate, age = 0) => {
    const latest = looseBounds(d)[1];
    return latest !== null && latest >= MIN_YEAR && year - (latest - age) >= LIVING_YEARS;
  };
  const dated = p.events.filter((e): e is { tag: string; date: ParsedDate } => isDated(e.date));
  const births = dated.filter((e) => e.tag === 'BIRT');
  if (births.length) {
    const latestBirth = Math.max(...births.map((e) => looseBounds(e.date)[1] ?? Infinity));
    const tooLate = dated.some((e) => e.tag !== 'BIRT' && (looseBounds(e.date)[0] ?? -Infinity) - latestBirth > LIVING_YEARS);
    return tooLate || !births.every((e) => longAgo(e.date));
  }
  const parents = (p.parentBirths ?? []).filter(isDated);
  return !(
    dated.some((e) => PRESENT_TAGS.has(e.tag))
    && dated.every((e) => longAgo(e.date, e.tag === 'MARR' ? MIN_ADULT_AGE : 0))
    && [...parents, ...(p.partnerAndChildBirths ?? []).filter(isDated)].every((d) => longAgo(d))
    // A parent born in 1905 cannot have a child who married in 1850: one of the two dates is wrong, perhaps by a century.
    && parents.every((d) => dated.every((e) => (looseBounds(d)[0] ?? -Infinity) + MIN_ADULT_AGE <= looseBounds(e.date)[1]!))
  );
}
