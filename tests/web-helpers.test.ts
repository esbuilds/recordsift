// Pure UI helpers written by the fleet agents: person story, URL state, timeline scale, map grouping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { getPerson } from '../src/core/service.ts';
import { parseDate } from '../src/core/dates.ts';
import { buildStory } from '../web/src/shell/story.ts';
import { readUrl, toSearch } from '../web/src/shell/url.ts';
import { alignShift, extentOf, stagger, tickSteps } from '../web/src/timeline/scale.ts';
import { groupByDistance } from '../web/src/map/cluster.ts';
import { placePath } from '../web/src/research/layout.ts';
import { findRelationship } from '../src/core/service.ts';

const db = openDb(':memory:');
commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
const text = (id: string) => buildStory(getPerson(db, id) as never).map((c) => c.segs.map((s) => (s.k === 'text' ? s.v : s.k === 'name' ? s.name : s.k === 'place' ? s.raw : s.d.label)).join(' '));

test('story reports conflicting births instead of picking one, and never claims someone is living', () => {
  const mary = text('demo:I9').join(' | ');
  assert.match(mary, /Two birth dates are recorded/);
  assert.match(mary, /Søren Lindqvist/);
  assert.doesNotMatch(mary, /living|alive/i);
  const pj = text('demo:I16').join(' | ');
  assert.doesNotMatch(pj, /Died|living/i, 'no death recorded means no death clause');
});

test('story keeps uncertainty wording', () => {
  assert.match(text('demo:I14').join(' '), /between 1904 and 1906/);
});

test('URL state round-trips ids only and rejects bad values', () => {
  const s = { ds: 'demo', person: 'demo:I9', tab: 'timeline' as const, years: [1880, 1920] as [number, number], event: 'demo:I9:e0' };
  assert.deepEqual(readUrl(toSearch(s)), s);
  assert.deepEqual(readUrl('?p=demo:I9&tab=bogus&y=1920-1880'), { ds: null, person: 'demo:I9', tab: 'graph', years: null, event: null });
  assert.equal(readUrl('?y=1880-1900').years, null, 'years without a person are ignored');
});

test('timeline scale: alignment, extents and stacking stay honest', () => {
  assert.equal(alignShift(parseDate('BEF 1880')), null, 'open-ended births cannot be aligned');
  assert.equal(alignShift(parseDate('1880')), 1880.5);
  const x = (y: number) => y * 10;
  assert.equal(extentOf(parseDate('12 MAR 1848'), x).pin, true);
  const yr = extentOf(parseDate('1848'), x);
  assert.equal(yr.pin, false);
  assert.equal(yr.x1 - yr.x0, 10, 'a year-precision date spans its year');
  const approx = extentOf(parseDate('ABT 1880'), x);
  assert.ok(approx.x1 - approx.x0 > 10, 'approximate dates draw wider than their literal year');
  assert.deepEqual(stagger([[0, 10], [5, 15], [20, 30]]).rows, [0, 1, 0]);
  const t = tickSteps(1);
  assert.ok(t.major * 1 >= 56);
});

test('map grouping merges only markers within the radius', () => {
  const pts = [{ id: 'a', x: 0, y: 0, weight: 3 }, { id: 'b', x: 5, y: 0, weight: 1 }, { id: 'c', x: 100, y: 0, weight: 1 }];
  assert.deepEqual(groupByDistance(pts, 10).map((g) => g.map((p) => p.id)), [['a', 'b'], ['c']]);
  assert.equal(groupByDistance(pts, 0).length, 3);
});

test('connection diagram layout: parents above children, partners side by side, no two people in one cell', () => {
  const step = (from: string, to: string, relation: 'parent' | 'child' | 'partner') => ({ from, to, relation });
  assert.deepEqual(placePath([]), []);
  // In-law: A's partner's parent.
  assert.deepEqual(placePath([step('a', 'p', 'partner'), step('p', 'q', 'parent')]), [
    { id: 'a', col: 0, level: 1 }, { id: 'p', col: 1, level: 1 }, { id: 'q', col: 1, level: 0 },
  ]);
  // Shared descendant: A, A's child, the child's other parent.
  assert.deepEqual(placePath([step('a', 'c', 'child'), step('c', 'b', 'parent')]), [
    { id: 'a', col: 0, level: 0 }, { id: 'c', col: 0, level: 1 }, { id: 'b', col: 1, level: 0 },
  ]);
  // Step-sibling: up to a parent, across to the parent's partner, down to that partner's child.
  assert.deepEqual(placePath([step('a', 'f', 'parent'), step('f', 's', 'partner'), step('s', 'b', 'child')]), [
    { id: 'a', col: 0, level: 1 }, { id: 'f', col: 0, level: 0 }, { id: 's', col: 1, level: 0 }, { id: 'b', col: 1, level: 1 },
  ]);
  // Up, down, up again: every turn starts a new column.
  const zig = placePath([step('a', 'p', 'parent'), step('p', 's', 'child'), step('s', 'q', 'parent'), step('q', 'g', 'parent')]);
  assert.deepEqual(zig.map((n) => [n.col, n.level]), [[0, 2], [0, 1], [1, 2], [2, 1], [2, 0]]);

  // Real paths from the demo data never put two people in the same cell.
  const db = openDb(':memory:');
  commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
  const ids = (db.prepare('SELECT id FROM persons ORDER BY id').all() as { id: string }[]).map((r) => r.id);
  let drawn = 0;
  for (const x of ids.slice(0, 12)) for (const y of ids) {
    if (x === y) continue;
    for (const path of findRelationship(db, x, y).connectingPaths) {
      const placed = placePath(path.steps);
      assert.equal(placed.length, path.steps.length + 1);
      assert.equal(new Set(placed.map((n) => `${n.col}/${n.level}`)).size, placed.length, `${x} to ${y}`);
      path.steps.forEach((s, i) => {
        const d = placed[i + 1].level - placed[i].level;
        assert.equal(d, s.relation === 'parent' ? -1 : s.relation === 'child' ? 1 : 0);
      });
      drawn++;
    }
  }
  assert.ok(drawn > 50);
});

test('privacy date masking drops day and month in every supported calendar', async () => {
  const { makeMask } = await import('../web/src/mask.ts');
  const m = makeMask(true);
  assert.equal(m.dateLabel('12 Mar 1848'), '1848');
  assert.equal(m.dateLabel('about Mar 1880'), 'about 1880');
  assert.equal(m.date(parseDate('@#DHEBREW@ 1 TSH 5785')).includes('Tishrei'), false);
  assert.equal(m.date(parseDate('@#DFRENCH R@ 1 VEND 1')).includes('Vendémiaire'), false);
  assert.equal(m.date(parseDate('@#DJULIAN@ 4 OCT 1582')).includes('Oct'), false);
  assert.equal(makeMask(false).dateLabel('12 Mar 1848'), '12 Mar 1848');
});
