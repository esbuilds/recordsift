// Files written by the genealogy programs themselves, not modelled on their documentation (that is fixtures/compat/).
// Every person is invented: each file is Recordsift's own demo family (fixtures/demo.ged) put through the program.
// How each was made, and the lines edited afterwards, are in docs/COMPATIBILITY.md under "Real exports".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { checkup } from '../src/core/checkup.ts';

const load = (name: string) => parseGedcom(readFileSync(new URL(`../fixtures/real/${name}`, import.meta.url)), name, 'r');

test('Gramps 6.0.8: the demo family after a Gramps import and GEDCOM export', () => {
  const d = load('gramps-6.ged');
  const s = d.summary;
  assert.equal(s.producedBy, 'Gramps');
  assert.equal(s.gedcomVersion, '5.5.1');
  assert.deepEqual([s.stats.people, s.stats.families, s.stats.sources], [30, 12, 7], 'same people, families and sources as the demo');
  assert.deepEqual([s.warningCounts.error, s.warningCounts.warning], [0, 0]);

  const db = openDb(':memory:');
  commitImport(db, d, { id: 'r', name: 'Gramps', kind: 'import' });
  const r = checkup(db, { datasetId: 'r' });
  // Two people were given whole-person citations before the round trip; Gramps keeps them at level 1.
  assert.deepEqual(r.facts.onWholeRecord, { people: 2, families: 0 });
  assert.match(r.headline, /% cite a source directly, 2 records cite one as a whole,/);
  // Gramps kept one of Mary Sullivan's two births (the 1879 baptism), so the demo's conflict is gone: its GEDCOM
  // exporter writes only the main birth and death (Gramps bug 0012966).
  const mary = d.persons.find((p) => p.names.some((n) => n.full === 'Mae Sullivan'))!;
  assert.deepEqual(mary.events.filter((e) => e.tag === 'BIRT').map((e) => e.date?.raw), ['1879']);
  assert.equal(r.findings.byRule.conflicting_values.total, 0);

  // Nothing from the machine that made the file: the two path lines were reset by hand.
  const text = readFileSync(new URL('../fixtures/real/gramps-6.ged', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /\/Users\/|\/private\/|\/home\/|[A-Z]:\\/);
});
