import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, commitImport, deleteDataset } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import * as S from '../src/core/service.ts';
import { findResearchGaps } from '../src/core/rules.ts';

const demoBuf = readFileSync(new URL('../fixtures/demo.ged', import.meta.url));
function setup() {
  const db = openDb(':memory:');
  commitImport(db, parseGedcom(demoBuf, 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
  return db;
}
const P = (x: string) => `demo:${x}`;

test('re-import replaces instead of duplicating, keeps manual coordinates', () => {
  const db = setup();
  const springfield = S.listPlaces(db, 'demo').find((p) => p.raw === 'Springfield')!;
  S.setPlaceCoordinates(db, springfield.id, { lat: 39.78, lon: -89.65, basis: 'Family letter says Illinois' });
  commitImport(db, parseGedcom(demoBuf, 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
  assert.equal((db.prepare('SELECT count(*) n FROM persons').get() as any).n, 30);
  const again = S.listPlaces(db, 'demo').find((p) => p.raw === 'Springfield')!;
  assert.equal(again.lat, 39.78);
  assert.equal(again.coordSource, 'manual');
  assert.equal(again.coordBasis, 'Family letter says Illinois');
});

test('search: names, alternate names, accents, dates, places, unknowns', () => {
  const db = setup();
  const s = (q: Partial<S.SearchParams>) => S.searchPeople(db, { datasetId: 'demo', ...q });
  assert.deepEqual(s({ query: 'soren' }).results.map((r) => r.person.id), [P('I13')], 'accent-insensitive');
  assert.deepEqual(s({ query: 'lucja' }).results.map((r) => r.person.id), [P('I21')], 'Ł folds to l');
  const mae = s({ query: 'mae' }).results[0];
  assert.equal(mae.person.id, P('I9'));
  assert.deepEqual(mae.matchReasons, ['matched an alternate name']);
  const marys = s({ query: 'Mary Sullivan', birthYear: 1880, tolerance: 2 });
  assert.deepEqual(marys.results.map((r) => r.person.id).sort(), [P('I20'), P('I9')].sort());
  const withParents = marys.results.find((r) => r.person.id === P('I9'))!;
  assert.deepEqual(withParents.parents.map((p: any) => p.name).sort(), ['Catherine Walsh', 'John Sullivan']);
  assert.equal(s({ query: 'Mary Sullivan', place: 'chicago' }).results[0].person.id, P('I20'));
  const sull = s({ query: 'Sullivan', birthYear: 1900, tolerance: 50 });
  assert.ok(sull.unknownBirthExcluded >= 1, 'people with unknown birth are counted, not silently dropped');
  const inc = s({ query: 'Infant', birthYear: 1900, includeUnknownBirth: true });
  assert.equal(inc.results[0].person.id, P('I29'));
  assert.equal(s({ query: '%' }).total, 0, 'LIKE wildcards are escaped');
});

test('person detail: conflicts, incomplete info, provenance, family', () => {
  const db = setup();
  const mary = S.getPerson(db, P('I9'));
  assert.equal(mary.conflicts.length, 1);
  assert.equal(mary.conflicts[0].fact, 'Birth');
  assert.equal(mary.provenance.xref, '@I9@');
  assert.match(mary.provenance.raw!, /2 DATE ABT 1880/);
  assert.equal(mary.family.partnerships[0].partners[0].name, 'Søren Lindqvist');
  const infant = S.getPerson(db, P('I29'));
  assert.ok(infant.incomplete.some((t) => /No birth event/.test(t)));
  const pj = S.getFamily(db, P('I16'));
  assert.equal(pj.partnerships.length, 2);
  const michael = S.getFamily(db, P('I24'));
  assert.deepEqual(michael.siblings.map((s) => s.person.id), [P('I25')]);
  assert.deepEqual(michael.halfSiblings.map((s) => s.person.id), [P('I23')], 'half-sibling through another family of the father');
});

test('evidence: event citations and original lines', () => {
  const db = setup();
  const ev = S.getEvidence(db, { eventId: P('I9:e1') }) as any;
  assert.equal(ev.event.date.label, 'about 1880');
  assert.equal(ev.citations[0].page, 'Sheet 4B, age given as 20');
  assert.equal(Object.values(ev.sources as Record<string, any>)[0].title, '1900 United States Federal Census, Boston Ward 12');
  assert.deepEqual(ev.originalLines.slice(0, 2), ['1 BIRT', '2 DATE ABT 1880']);
  const src = S.getEvidence(db, { sourceId: 'demo:src:S4' }) as any;
  assert.ok(src.citedBy.length >= 3);
  assert.throws(() => S.getEvidence(db, { eventId: 'demo:I9:e99' }), /No event/);
});

test('relationships: double connection via repeated ancestors, adoptive and step not biological', () => {
  const db = setup();
  const r = S.findRelationship(db, P('I18'), P('I24'));
  assert.deepEqual(r.relationships.map((x) => x.termOnly), ['second cousin', 'third cousin']);
  assert.ok(r.note?.includes('More than one'));
  const pj = S.findRelationship(db, P('I16'), P('I1'));
  assert.equal(pj.relationships.length, 2, 'great-grandparent through two lines (pedigree collapse)');
  assert.ok(pj.relationships.every((x) => x.termOnly === 'great-grandparent'));
  const adopt = S.findRelationship(db, P('I19'), P('I18'));
  assert.equal(adopt.relationships[0].termOnly, 'sibling');
  assert.match(adopt.relationships[0].qualifier, /not a biological relationship/);
  const step = S.findRelationship(db, P('I25'), P('I24'));
  assert.ok(step.relationships.some((x) => /step/.test(x.qualifier)));
  const inlaw = S.findRelationship(db, P('I13'), P('I10'));
  assert.equal(inlaw.relationships.length, 0);
  assert.equal(inlaw.connectingPaths[0].kind, 'includes a partner link');
  const none = S.findRelationship(db, P('I20'), P('I1'));
  assert.equal(none.relationships.length + none.connectingPaths.length, 0, 'disconnected families have no path');
});

test('graph: one node per person, repeated ancestors marked, caps respected', () => {
  const db = setup();
  const g = S.graphNeighborhood(db, { focusId: P('I16'), up: 4, down: 2 });
  assert.equal(new Set(g.nodes.map((n) => n.id)).size, g.nodes.length);
  assert.equal(g.nodes.find((n) => n.id === P('I1'))!.repeatedAncestorLines, 2);
  const small = S.graphNeighborhood(db, { focusId: P('I16'), up: 8, down: 8, maxNodes: 5 });
  assert.equal(small.nodes.length, 5);
  assert.equal(small.truncated, true);
  const birthOnly = S.graphNeighborhood(db, { focusId: P('I19'), up: 1, down: 0, pedigrees: ['birth'] });
  assert.deepEqual(birthOnly.nodes.map((n) => n.id).sort(), [P('I19'), P('I32')].sort());
  const f = S.graphNeighborhood(db, { focusId: P('I16'), up: 0, down: 1 });
  const james = f.unions.find((u) => u.id === 'demo:fam:F10')!.children.find((c) => c.id === P('I25'))!;
  assert.equal(james.pedigree, 'mixed: step / birth');
  // per-parent links sit alongside the merged string, one per recorded parent in that family record
  assert.deepEqual(james.links.map((l) => [l.parentId, l.pedigree]).sort(), [[P('I16'), 'step'], [P('I22'), 'birth']].sort());
  assert.ok(james.links.every((l) => typeof l.pedigreeRaw === 'string'), 'raw _FREL/_MREL text is kept');
  // filteredParents: recorded parents left out by the pedigree filter, separate from hiddenParents and from "not recorded"
  const daniel = birthOnly.nodes.find((n) => n.id === P('I19'))!;
  assert.equal(daniel.filteredParents, 2, 'two adoptive parents exist but the filter excludes them');
  assert.equal(daniel.hiddenParents, 0);
  const all = S.graphNeighborhood(db, { focusId: P('I19'), up: 1, down: 0 });
  assert.ok(all.nodes.every((n) => n.filteredParents === 0), 'no filter, nothing filtered');
  const none = S.graphNeighborhood(db, { focusId: P('I19'), up: 0, down: 0, pedigrees: ['birth'] });
  assert.equal(none.nodes.find((n) => n.id === P('I19'))!.hiddenParents, 1, 'allowed but beyond the depth: hidden, not filtered');
});

test('research checks: rule, facts, cautious wording, approximate dates respected', () => {
  const db = setup();
  const r = findResearchGaps(db, { datasetId: 'demo' });
  const chrono = r.findings.filter((f) => f.rule === 'chronology');
  assert.equal(chrono.length, 1);
  assert.deepEqual(chrono[0].factIds, [P('I3:e2'), P('I3:e1')]);
  const pc = r.findings.filter((f) => f.rule === 'parent_child_dates');
  assert.deepEqual(pc.map((f) => f.personIds), [[P('I28'), P('I27')], [P('I28'), P('I20')]]);
  assert.deepEqual(pc.map((f) => f.severity), ['review', 'info'], 'the ABT 1880 mother is flagged only as doubtful');
  assert.equal(r.findings.filter((f) => f.rule === 'conflicting_values').length, 1);
  assert.ok(r.findings.every((f) => !/\bwrong\b/i.test(f.explanation)));
  const branch = findResearchGaps(db, { datasetId: 'demo', rootId: P('I16'), depth: 3, rules: ['missing_citation'] });
  assert.ok(branch.findings.every((f) => f.rule === 'missing_citation'));
  assert.match(branch.scope, /Patrick Joseph Sullivan and ancestors/);
  const limited = findResearchGaps(db, { datasetId: 'demo', limit: 2 });
  assert.equal(limited.findings.length, 2);
  assert.equal(limited.truncated, true);
});

test('coverage separates positions from unique people', () => {
  const db = setup();
  const c = S.coverage(db, P('I16'), 3);
  assert.deepEqual(c.generations.map((g) => [g.expectedPositions, g.positionsKnown, g.uniquePeople]), [[2, 2, 2], [4, 4, 4], [8, 4, 2]]);
});

test('overview counts disconnected groups; delete cascades', () => {
  const db = setup();
  const o = S.datasetOverview(db, 'demo');
  assert.equal(o.connectedGroups, 2);
  assert.ok(deleteDataset(db, 'demo'));
  for (const t of ['persons', 'families', 'parent_links', 'sources', 'places']) assert.equal((db.prepare(`SELECT count(*) n FROM ${t}`).get() as any).n, 0, t);
});

test('cycles do not hang traversals', () => {
  const db = openDb(':memory:');
  commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/malformed.ged', import.meta.url)), 'm.ged', 'bad'), { id: 'bad', name: 'Bad', kind: 'import' });
  const g = S.graphNeighborhood(db, { focusId: 'bad:A', up: 8, down: 8 });
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ['bad:A', 'bad:B']);
  const r = S.findRelationship(db, 'bad:A', 'bad:B');
  assert.ok(r.connectingPaths.length > 0);
  assert.ok(S.coverage(db, 'bad:A', 6).generations.length <= 6);
  const gaps = findResearchGaps(db, { datasetId: 'bad' });
  assert.ok(gaps.findings.some((f) => f.rule === 'import_problem' && /loop/.test(f.explanation)));
});

test('PersonRef carries the surname of the primary name, null when the file gives none', () => {
  const db = setup();
  const nora = S.searchPeople(db, { datasetId: 'demo', query: 'Bhriain' }).results[0].person;
  assert.equal(nora.surname, 'Ní Bhriain', 'a two-word surname is kept whole');
  assert.equal(S.refs(db, [nora.id]).get(nora.id)!.surname, 'Ní Bhriain');
  assert.equal(S.refs(db, [P('I9')]).get(P('I9'))!.surname, 'Sullivan', 'the primary name, not the married name');
  const graph = S.graphNeighborhood(db, { focusId: P('I9') });
  assert.equal(graph.nodes.find((n) => n.id === P('I9'))!.surname, 'Sullivan', 'graph nodes carry it for the fan chart');
  assert.ok(graph.nodes.every((n) => n.surname === null || typeof n.surname === 'string'));

  const ged = ['0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8',
    '0 @I1@ INDI', '1 NAME Cher',
    '0 @I2@ INDI', '1 NAME Anna Maria', '2 SURN van der Berg',
    '0 @I3@ INDI', '1 NAME Jan //', '0 TRLR'].join('\n');
  commitImport(db, parseGedcom(Buffer.from(ged), 's.ged', 'sn'), { id: 'sn', name: 'Surnames', kind: 'import' });
  const r = S.refs(db, ['sn:I1', 'sn:I2', 'sn:I3']);
  assert.equal(r.get('sn:I1')!.surname, null, 'no slashes: the last word is not guessed to be a surname');
  assert.equal(r.get('sn:I2')!.surname, 'van der Berg', 'SURN is used');
  assert.equal(r.get('sn:I3')!.surname, null, 'empty slashes');
});
