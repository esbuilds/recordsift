// People list as CSV, through the output mask. A hidden (possibly living) person keeps a row, so the count
// of people in the view stays true, but the row carries "Living person" and nothing else that identifies them.
import type { ParsedDate } from '../api.ts';
import type { Mask } from '../mask.ts';

export interface CsvPerson { id: string; name: string; birth: ParsedDate | null; death: ParsedDate | null; generation: number }

/** Quotes every cell and defuses spreadsheet formulas (imported names are untrusted text). */
const cell = (c: string) => `"${(/^[=+\-@\t\r]/.test(c) ? `'${c}` : c).replace(/"/g, '""')}"`;

export function peopleCsv(people: CsvPerson[], m: Mask): string {
  const rows = [['id', 'name', 'birth', 'death', 'generation_relative_to_focus'], ...people.map((n) => {
    const pm = m.of(n);
    return [m.on || pm.blank ? '' : n.id, m.name(n), pm.date(n.birth), pm.blank ? '' : n.death ? pm.date(n.death) : 'not recorded', String(n.generation)];
  })];
  return rows.map((r) => r.map(cell).join(',')).join('\n');
}

/** File names say what was hidden and never carry a person's name. */
export const csvFileName = (m: Mask) => (m.mode === 'all' ? 'recordsift-people-masked.csv' : m.mode === 'living' ? 'recordsift-people-living-hidden.csv' : 'recordsift-people.csv');
