// Share artifacts and exports: in default settings nothing about a possibly-living person leaves the app.
// Runs the same pure functions the UI uses (mask, models, SVG output, CSV) over a synthetic family.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { coverage, findRelationship, getPerson, graphNeighborhood } from '../src/core/service.ts';
import { findResearchGaps } from '../src/core/rules.ts';
import { possiblyLiving } from '../src/shared/living.ts';
import { LIVING_NAME, isPossiblyLiving, lifeIndex, makeMask, type Mask, type Protection } from '../web/src/mask.ts';
import { buildIndex, fanSlots } from '../web/src/graph/model.ts';
import { personFacts, tierOf, type PersonFacts } from '../web/src/share/facts.ts';
import { fanArtifact, fanModel } from '../web/src/share/fan.ts';
import { scoreModel, scorecardArtifact } from '../web/src/share/scorecard.ts';
import { relatedArtifact, relatedModel } from '../web/src/share/related.ts';
import { csvFileName, peopleCsv } from '../web/src/share/csv.ts';
import { PALETTES, fitText, sceneText, toSvg, wrapText, type Artifact } from '../web/src/share/scene.ts';
import { FIXTURE_BURIAL_ONLY, FIXTURE_LIVING, SHARE_FIXTURE_GED, SHARE_FIXTURE_NAME } from '../web/src/share/testing/fixture.ts';

const DS = 'fx';
const db = openDb(':memory:');
const parsed = parseGedcom(Buffer.from(SHARE_FIXTURE_GED), SHARE_FIXTURE_NAME, DS);
commitImport(db, parsed, { id: DS, name: 'Share fixture', kind: 'import' });
const id = (xref: string) => `${DS}:${xref}`;
const ROOT = id('I1'), COUSIN = id('I20'), DEPTH = 4;

// ---------- what must never appear: everything recorded about each possibly-living person
const DEATH = new Set(['DEAT', 'BURI', 'CREM']);
const living = parsed.persons.filter((p) => possiblyLiving({ birth: p.events.find((e) => e.tag === 'BIRT')?.date ?? null, deathRecorded: p.events.some((e) => DEATH.has(e.tag)) }));
const others = parsed.persons.filter((p) => !living.includes(p));
const placeRaw = new Map(parsed.places.map((p) => [p.id, p.raw]));
const otherSurnames = new Set(others.map((p) => p.names[0].surname));
const secrets = new Map<string, string>(); // token -> why it is private
for (const p of living) {
  for (const n of p.names) {
    secrets.set(n.full, `name of ${p.xref}`);
    if (n.given) secrets.set(n.given, `given name of ${p.xref}`);
    if (n.surname && !otherSurnames.has(n.surname)) secrets.set(n.surname, `surname of ${p.xref}`);
  }
  for (const e of p.events) {
    if (e.date?.raw) secrets.set(e.date.raw, `date of ${p.xref}`);
    if (e.date?.label) secrets.set(e.date.label, `date of ${p.xref}`);
    for (const pt of [e.date?.start, e.date?.end]) if (pt) secrets.set(String(pt.y), `year of ${p.xref}`);
    const place = e.place && placeRaw.get(e.place.id);
    if (place) { secrets.set(place, `place of ${p.xref}`); secrets.set(place.split(',')[0], `place of ${p.xref}`); }
    if (e.value) secrets.set(e.value, `event text of ${p.xref}`);
  }
}
const assertClean = (what: string, text: string) => {
  for (const [token, why] of secrets) assert.ok(!text.includes(token), `${what} contains "${token}" (${why})`);
};
/** Everything an artifact would put in a file or on the page. */
const everything = (a: Artifact) => [toSvg(a.scene, a.alt), a.alt, a.fileBase, ...sceneText(a.scene)].join('\n');

// ---------- the same data the dialog loads over HTTP
const graph = (() => {
  const g = graphNeighborhood(db, { focusId: ROOT, up: DEPTH, down: 0 });
  const nodes = g.nodes.filter((n) => n.focus || n.generation < 0);
  return { ...g, nodes };
})();
const slots = fanSlots(graph, buildIndex(graph.unions), DEPTH);
const facts = new Map<string, PersonFacts>(graph.nodes.map((n) => [n.id, personFacts(getPerson(db, n.id))]));
const maskFor = (mode: Protection, people: Iterable<PersonFacts> = facts.values()): Mask => makeMask(mode, lifeIndex(people));
const light = PALETTES.light;

test('fixture: the living set is what the fixture says, and it is not empty', () => {
  assert.deepEqual(living.map((p) => p.xref.replace(/@/g, '')).sort(), [...FIXTURE_LIVING].sort());
  assert.ok(secrets.has('Wrenna Okonjo-Bly') && secrets.has('Zennor Hollow') && secrets.has('1985') && secrets.has('Lighthouse keeper at Cape Brannoch'));
  assert.ok(!secrets.has('Okonjo-Bly'), 'a surname shared with a deceased ancestor is not treated as private');
});

test('mask: the three levels, and the boolean form older callers use', () => {
  const wrenna = facts.get(ROOT)!, edmund = facts.get(id('I4'))!;
  assert.equal(makeMask(false).name(wrenna), 'Wrenna Okonjo-Bly');
  assert.equal(makeMask(false).mode, 'off');
  assert.equal(makeMask(true).mode, 'all');
  assert.match(makeMask(true).name(wrenna), /^Person [0-9A-Z]{6}$/);
  assert.match(makeMask('all').name(edmund), /^Person [0-9A-Z]{6}$/);
  const m = maskFor('living');
  assert.equal(m.name(wrenna), LIVING_NAME);
  assert.equal(m.nameText(wrenna.id, wrenna.name), LIVING_NAME);
  assert.equal(m.name(edmund), 'Edmund Okonjo-Bly');
  assert.equal(m.on, false, 'hiding living people is not the screenshot privacy mode');
});

test('mask: per-person values go through of(), which blanks dates, places and text for a hidden person', () => {
  const m = maskFor('living');
  const wrenna = facts.get(ROOT)!, edmund = facts.get(id('I4'))!;
  const hid = m.of(wrenna), shown = m.of(edmund);
  assert.equal(hid.date(wrenna.birth), '');
  assert.equal(hid.short(wrenna.birth), '');
  assert.equal(hid.place('Zennor Hollow, Cornwall'), '');
  assert.equal(hid.text('a note'), '');
  assert.equal(hid.event({ tag: 'EVEN', label: 'Lighthouse posting' }), '');
  assert.doesNotMatch(hid.life(wrenna), /1985/);
  assert.match(shown.date(edmund.birth), /1922/);
  assert.equal(shown.place('Harrowgate Mill, Veldmark'), 'Harrowgate Mill, Veldmark');
  assert.equal(makeMask('off').of(wrenna).place('Zennor Hollow, Cornwall'), 'Zennor Hollow, Cornwall');
});

test('mask: unknown people and thin references err towards living', () => {
  const m = makeMask('living');
  assert.equal(m.name({ id: 'x', name: 'Nobody Known' }), LIVING_NAME, 'no life facts at all');
  assert.equal(m.nameText('x', 'Nobody Known'), LIVING_NAME);
  assert.equal(m.name({ id: 'y', name: 'Old Record', birth: null, death: null } as never), LIVING_NAME, 'no birth and no death');
  assert.equal(lifeIndex().living('never-seen'), true);
  // Burial only: PersonRef now carries deathRecorded (any DEAT/BURI/CREM), so a thin reference agrees with the full record.
  const full = facts.get(id(FIXTURE_BURIAL_ONLY))!;
  const ref = graph.nodes.find((n) => n.id === full.id)!;
  assert.equal(full.deathRecorded, true);
  assert.equal(ref.death, null);
  assert.equal(ref.deathRecorded, true);
  assert.equal(isPossiblyLiving(full), false);
  assert.equal(isPossiblyLiving(ref), false);
  // Without deathRecorded (older callers) the mask still falls back to death !== null, which hides more, never less.
  assert.equal(isPossiblyLiving({ birth: ref.birth, death: null } as never), true);
  assert.equal(lifeIndex([full]).add([ref]).living(full.id), false, 'a thinner reference does not undo a recorded death');
  assert.equal(lifeIndex([ref]).add([full]).living(full.id), false);
});

test('coverage fan: default settings show no living person, no names at all, and leave living slots blank', () => {
  const m = maskFor('living');
  const model = fanModel(slots, facts, m, { names: false });
  const art = fanArtifact(model, light, m);
  assertClean('fan', everything(art));
  assertClean('fan model', JSON.stringify(model));
  assert.equal(model.living, 5, 'start, both parents and two grandparents');
  const blank = model.cells.filter((c) => c.state === 'living');
  assert.ok(blank.length >= 5 && blank.every((c) => c.facts === 0 && c.cited === 0 && c.name === null), 'a blank slot keeps no counts');
  assert.ok(model.cells.every((c) => c.name === null));
  for (const p of others) assert.ok(!everything(art).includes(p.names[0].full), 'no names by default, deceased included');
  assert.match(art.alt, /5 possibly living people left blank/);
  assert.match(art.alt, /No names are shown/);
  assert.match(everything(art), /Made with Recordsift/);
  assert.match(everything(art), /Living people hidden/);
  assert.equal(art.protection, 'living');
});

test('coverage fan: the names option names deceased ancestors only', () => {
  const m = maskFor('living');
  const model = fanModel(slots, facts, m, { names: true });
  const out = everything(fanArtifact(model, PALETTES.dark, m));
  assertClean('fan with names', out);
  assertClean('fan model with names', JSON.stringify(model));
  assert.match(out, /Edmund Okonjo-Bly/);
  assert.ok(model.cells.some((c) => c.name === 'Philippa Rennick'), 'burial only counts as deceased when the full record is used');
  assert.ok(!out.includes(LIVING_NAME), 'living slots are blank, not labelled');
});

test('coverage fan: counts follow citations attached to each fact', () => {
  const edmund = facts.get(id('I4'))!;
  assert.deepEqual([edmund.facts, edmund.cited], [3, 3], 'name, birth and death, all cited');
  const matteo = facts.get(id('I13'))!;
  assert.deepEqual([matteo.facts, matteo.cited], [3, 0]);
  assert.deepEqual([tierOf(3, 3), tierOf(4, 2), tierOf(4, 1), tierOf(3, 0), tierOf(0, 0)], [3, 2, 1, 0, 0]);
  const off = fanModel(slots, facts, maskFor('off'), { names: false });
  assert.equal(off.living, 0);
  assert.equal(off.slots, 30);
  assert.equal(off.recorded, 12);
  assert.deepEqual(off.byRing.map((g) => g.recorded), [2, 4, 5, 1]);
  const hid = fanModel(slots, facts, maskFor('living'), { names: false });
  assert.ok(hid.facts < off.facts, 'hidden people are left out of the totals as well');
});

test('protection off names everyone; mask everyone names no one', () => {
  const off = maskFor('off');
  assert.match(everything(fanArtifact(fanModel(slots, facts, off, { names: true }), light, off)), /Corwin Okonjo-Bly/);
  const all = maskFor('all');
  const model = fanModel(slots, facts, all, { names: true });
  const out = everything(fanArtifact(model, light, all));
  assert.equal(model.names, false);
  for (const p of parsed.persons) assert.ok(!out.includes(p.names[0].full));
  assert.match(out, /Names and places masked/);
});

test('checkup scorecard: counts only', () => {
  const cov = coverage(db, ROOT, DEPTH);
  const research = findResearchGaps(db, { datasetId: DS, rootId: ROOT, depth: DEPTH });
  const model = scoreModel([...facts.values()], cov, research, DEPTH);
  assert.equal(model.people, 13);
  assert.equal(model.facts, [...facts.values()].reduce((n, p) => n + p.facts, 0));
  assert.ok(model.cited > 0 && model.cited < model.facts);
  assert.ok(model.reviewDates >= 1, 'the event dated after a death is counted');
  assert.equal(model.covered, 4);
  assert.deepEqual(model.generations.map((g) => g.known), [2, 4, 5, 1]);
  const art = scorecardArtifact(model, light, 'living');
  const out = everything(art);
  assertClean('scorecard', out);
  for (const p of parsed.persons) assert.ok(!out.includes(p.names[0].full) && !out.includes(p.names[0].given!), 'no names on the scorecard');
  assert.match(out, /Made with Recordsift/);
  assert.match(art.alt, new RegExp(`${model.facts} facts recorded, ${model.cited} with a citation`));
});

test('how we are related: deceased ancestors are named, living people appear by role', () => {
  const rel = findRelationship(db, ROOT, COUSIN);
  const ids = new Set([rel.a.id, rel.b.id, ...Object.keys(rel.people)]);
  const m = maskFor('living', [...ids].map((i) => personFacts(getPerson(db, i))));
  const model = relatedModel(rel, m);
  const art = relatedArtifact(model, light, m);
  const out = everything(art);
  assertClean('related card', out);
  assertClean('related model', JSON.stringify(model));
  assert.equal(model.headline, 'You and your second cousin');
  assert.deepEqual(model.top.map((n) => n.label), ['Tobias Okonjo-Bly', 'Ilse Vandermeer']);
  assert.match(model.top[0].detail, /1890.*1960/);
  assert.deepEqual(model.left.map((n) => n.label), ['Edmund Okonjo-Bly', 'Your parent', 'You']);
  assert.deepEqual(model.right.map((n) => n.label), ['Beatrix Okonjo-Bly', "Your second cousin's parent", 'Your second cousin']);
  assert.equal(model.hidden, 4);
  assert.ok(model.left.concat(model.right).filter((n) => n.role).every((n) => n.detail === ''), 'no dates for a person shown by role');
  assert.match(out, /Living people hidden/);
  assert.match(art.alt, /4 living people shown by role/);
});

test('how we are related: other levels, and people with no shared ancestor', () => {
  const rel = findRelationship(db, ROOT, COUSIN);
  assert.equal(relatedModel(rel, makeMask('off')).headline, 'Wrenna Okonjo-Bly and Lucan Hartigan-Mbeki');
  const all = makeMask('all');
  const masked = everything(relatedArtifact(relatedModel(rel, all), light, all));
  for (const p of parsed.persons) assert.ok(!masked.includes(p.names[0].full));
  assertClean('related card with everyone masked', masked);
  assert.match(masked, /b\. 1890, d\. 1960/, 'years of the dead are kept, as in Privacy mode on screen');
  // With only PersonRefs (no full records) the card still hides every living person.
  const thin = makeMask('living', lifeIndex([rel.a, rel.b, ...Object.values(rel.people)]));
  assertClean('related card from PersonRefs', everything(relatedArtifact(relatedModel(rel, thin), light, thin)));
  // Direct line: a deceased great-grandparent of the starting person.
  const direct = relatedModel(findRelationship(db, ROOT, id('I9')), maskFor('living'));
  assert.deepEqual(direct.top.map((n) => n.label), ['Tobias Okonjo-Bly']);
  assert.equal(direct.left[direct.left.length - 1].label, 'You');
  assert.equal(direct.right.length, 0);
  const none = relatedModel(findRelationship(db, id('I14'), id('I13')), maskFor('living'));
  assert.equal(none.found, false);
  assertClean('no-relationship card', everything(relatedArtifact(none, light, maskFor('living'))));
});

test('CSV export: living people keep a row and lose everything else', () => {
  const people = graphNeighborhood(db, { focusId: ROOT, up: 4, down: 2 }).nodes;
  // The graph view only has PersonRefs, so the burial-only person is hidden too (the safe direction).
  const m = makeMask('living', lifeIndex(people));
  const csv = peopleCsv(people, m);
  assertClean('CSV', csv);
  assert.equal(csv.split('\n').length, people.length + 1, 'one row per person');
  assert.ok(csv.includes(`"","${LIVING_NAME}","","",`), 'id, dates and "not recorded" are all dropped for a hidden person');
  assert.match(csv, /"fx:I4","Edmund Okonjo-Bly"/);
  assert.match(csv, /Philippa Rennick/, 'burial-only Philippa is deceased, so she is shown');
  assert.ok(!csv.includes('Anselm'), 'no birth and no death: possibly living, hidden');
  assert.match(peopleCsv(people, makeMask('off')), /Wrenna Okonjo-Bly/);
  const masked = peopleCsv(people, makeMask(true));
  assert.match(masked, /"","Person [0-9A-Z]{6}"/);
  assert.match(masked, /"1922"/, 'Privacy mode keeps the year for the dead');
  assert.ok(!masked.includes('1985') && !masked.includes('1955'), 'and gives no date for someone who may be living');
  assert.equal(csvFileName(m), 'recordsift-people-living-hidden.csv');
});

test('file names and alt text never carry a personal name, at any level', () => {
  const words = new Set(parsed.persons.flatMap((p) => [p.names[0].given!, p.names[0].surname!]).map((w) => w.toLowerCase()));
  const rel = findRelationship(db, ROOT, COUSIN);
  for (const mode of ['off', 'living', 'all'] as Protection[]) {
    const m = maskFor(mode);
    const arts = [
      fanArtifact(fanModel(slots, facts, m, { names: true }), light, m),
      scorecardArtifact(scoreModel([...facts.values()], coverage(db, ROOT, DEPTH), findResearchGaps(db, { datasetId: DS, rootId: ROOT, depth: DEPTH }), DEPTH), light, mode),
      relatedArtifact(relatedModel(rel, m), light, m),
    ];
    for (const a of arts) {
      assert.match(a.fileBase, /^recordsift-[a-z-]+$/);
      for (const w of words) assert.ok(!a.fileBase.includes(w));
      assert.ok(a.alt.length > 40, 'alt text describes the artifact');
    }
    assert.match(csvFileName(m), /^recordsift-people[a-z-]*\.csv$/);
  }
});

test('SVG output is escaped text only, and text helpers stay inside their box', () => {
  const svg = toSvg({ w: 10, h: 10, bg: '#ffffff', shapes: [{ t: 'text', x: 0, y: 0, text: '<script>alert(1)</script> & "x"', size: 10, fill: '#000000' }] }, 'a < b');
  assert.ok(!svg.includes('<script>'));
  assert.match(svg, /&lt;script&gt;/);
  assert.match(svg, /<title id="t">a &lt; b<\/title>/);
  assert.equal(fitText('short', 200, 14)!.size, 14);
  const cut = fitText('A very long name that cannot possibly fit in the space', 80, 14)!;
  assert.ok(cut.text.endsWith('…') && cut.size < 14);
  assert.equal(fitText('Anything', 5, 14), null);
  assert.ok(wrapText('one two three four five six seven eight nine ten', 60, 12, 2).length <= 2);
});
