// Performance smoke test on a realistically sized synthetic tree. Thresholds are generous; this guards
// against accidental quadratic behaviour, not micro-regressions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import * as S from '../src/core/service.ts';
import { findResearchGaps } from '../src/core/rules.ts';
import { generateGedcom } from '../scripts/gen-large.ts';

test('20,000 people: import, search, graph, relationship, research within budget', () => {
  const ged = Buffer.from(generateGedcom(20_000));
  const t0 = performance.now();
  const parsed = parseGedcom(ged, 'large.ged', 'big');
  const db = openDb(':memory:');
  commitImport(db, parsed, { id: 'big', name: 'Big', kind: 'import' });
  const importMs = performance.now() - t0;
  assert.equal(parsed.summary.stats.people, 20_000);
  assert.ok(importMs < 30_000, `import took ${importMs.toFixed(0)}ms`);

  let t = performance.now();
  const s = S.searchPeople(db, { datasetId: 'big', query: 'mary sullivan', birthYear: 1800, tolerance: 20 });
  assert.ok(s.results.length <= 25);
  assert.ok(performance.now() - t < 2000, 'search under 2s');

  t = performance.now();
  const first = S.searchPeople(db, { datasetId: 'big', query: 'mari sullavan', phonetic: true });
  const buildMs = performance.now() - t;
  assert.ok(first.total > 0 && buildMs < 5000, `first similar-spelling search (builds the code index) took ${buildMs.toFixed(0)}ms`);
  t = performance.now();
  S.searchPeople(db, { datasetId: 'big', query: 'mari sullavan', phonetic: true });
  assert.ok(performance.now() - t < 2000, 'similar-spelling search under 2s once indexed');

  const leaf = 'big:I19999';
  t = performance.now();
  const g = S.graphNeighborhood(db, { focusId: leaf, up: 8, down: 8 });
  assert.ok(g.nodes.length <= 250, 'graph is capped and never renders the whole tree');
  assert.ok(performance.now() - t < 2000);

  t = performance.now();
  S.findRelationship(db, leaf, 'big:I1');
  assert.ok(performance.now() - t < 5000, 'relationship search under 5s');

  t = performance.now();
  const gaps = findResearchGaps(db, { datasetId: 'big', limit: 100 });
  assert.ok(gaps.findings.length <= 100);
  assert.ok(performance.now() - t < 15_000);
  console.log(`  import ${importMs.toFixed(0)}ms for 20k people`);
});
