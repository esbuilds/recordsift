// Who might still be alive. Used to hide living people in exports, share images and AI tool results.
// Rule (the common genealogy convention, also used by FamilySearch): a person is treated as possibly living
// unless a death or burial is recorded, or the earliest possible birth is more than 110 years ago.
// Unknown birth with no death counts as possibly living: missing evidence is not evidence of death.
import type { ParsedDate } from './types.ts';
import { looseBounds } from '../core/dates.ts';

export const LIVING_YEARS = 110;

export interface LifeFacts {
  birth: ParsedDate | null;
  /** true when any death, burial or cremation event exists, dated or not */
  deathRecorded: boolean;
}

export function possiblyLiving(p: LifeFacts, now: Date = new Date()): boolean {
  if (p.deathRecorded) return false;
  const year = now.getUTCFullYear() + (now.getUTCMonth() + 1) / 12;
  // Use the latest possible birth so an uncertain date errs towards "possibly living".
  // No upper bound (unknown, unparsed, or "after 1890") means the person could have been born recently.
  // Approximate births are widened by the same tolerance the research checks use (ABT 1915 may be 1925).
  const latestBirth = p.birth ? looseBounds(p.birth)[1] : null;
  if (latestBirth === null) return true;
  return year - latestBirth < LIVING_YEARS;
}
