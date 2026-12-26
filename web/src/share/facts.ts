// Per-person counts behind the share artifacts, taken from a full person record (/api/person).
// A "fact" is one recorded name or one recorded event. It counts as cited when a citation is attached to
// that name or event itself; a citation on the record as a whole does not say which fact it supports.
import type { ParsedDate, PersonDetail } from '../api.ts';
import type { LifeSubject } from '../mask.ts';

export interface PersonFacts extends LifeSubject {
  id: string;
  name: string;
  birth: ParsedDate | null;
  death: ParsedDate | null;
  /** exact: any DEAT, BURI or CREM event, dated or not */
  deathRecorded: boolean;
  possiblyLiving: boolean;
  facts: number;
  cited: number;
}

const DEATH_TAGS = new Set(['DEAT', 'BURI', 'CREM']);

export function personFacts(d: Pick<PersonDetail, 'person'>): PersonFacts {
  const p = d.person;
  const items = [...p.names, ...p.events];
  return {
    id: p.id,
    name: p.ref.name,
    birth: p.ref.birth,
    death: p.ref.death,
    deathRecorded: p.events.some((e) => DEATH_TAGS.has(e.tag)),
    possiblyLiving: p.ref.possiblyLiving,
    facts: items.length,
    cited: items.filter((x) => x.citations.length > 0).length,
  };
}

/** 0 none cited, 1 under half, 2 half or more, 3 every fact. */
export type Tier = 0 | 1 | 2 | 3;
export const tierOf = (facts: number, cited: number): Tier => (facts === 0 || cited === 0 ? 0 : cited >= facts ? 3 : cited * 2 >= facts ? 2 : 1);
export const TIER_LABEL: Record<Tier, string> = { 3: 'Every fact cited', 2: 'Half or more cited', 1: 'Under half cited', 0: 'No fact cited' };
