// Event groups shared by the timeline (shape per group) and the map (colour per group, always with text).
export type EventGroup = 'birth' | 'marriage' | 'death' | 'migration' | 'residence' | 'other';

export const EVENT_GROUPS: { id: EventGroup; label: string }[] = [
  { id: 'birth', label: 'Birth or baptism' },
  { id: 'marriage', label: 'Marriage or partnership' },
  { id: 'death', label: 'Death or burial' },
  { id: 'migration', label: 'Migration' },
  { id: 'residence', label: 'Residence or occupation' },
  { id: 'other', label: 'Other' },
];

export const GROUP_LABEL = Object.fromEntries(EVENT_GROUPS.map((g) => [g.id, g.label])) as Record<EventGroup, string>;

const TAG_GROUP: Record<string, EventGroup> = {
  BIRT: 'birth', CHR: 'birth', BAPM: 'birth',
  MARR: 'marriage', MARB: 'marriage', MARC: 'marriage', MARL: 'marriage', MARS: 'marriage', ENGA: 'marriage', DIV: 'marriage', DIVF: 'marriage', ANUL: 'marriage',
  DEAT: 'death', BURI: 'death', CREM: 'death',
  EMIG: 'migration', IMMI: 'migration', NATU: 'migration',
  RESI: 'residence', CENS: 'residence', OCCU: 'residence',
};

export const groupOf = (tag: string): EventGroup => TAG_GROUP[tag] ?? 'other';
