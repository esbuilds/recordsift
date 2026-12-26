// Possibly-living people are withheld from MCP tool results unless the database owner opts in.
// Uses the synthetic demo family: its youngest generation has no death recorded and recent or unknown births.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { buildServer, envIncludeLiving } from '../src/mcp/server.ts';
import { livingIndex, redact, PLACEHOLDER } from '../src/mcp/living.ts';
import { livingAmong, personDoc } from '../src/core/service.ts';

const dir = mkdtempSync(join(tmpdir(), 'recordsift-living-'));
const dbPath = join(dir, 'recordsift.db');
const LIVING = ['I18', 'I19', 'I23', 'I24', 'I25', 'I30', 'I31', 'I32'].map((x) => `ds_test:${x}`);
const LIVING_NAMES = ['Adaeze Okafor', 'Daniel Okafor', 'Teresa Sullivan', 'Michael Sullivan', 'James Bennett', 'Seán Hennessy', 'Nóra Ní Bhriain', 'Grace Eze'];
// The demo also has a deceased Michael Sullivan (I6, the living one's namesake ancestor), so that name alone proves nothing.
const UNIQUE_LIVING_NAMES = [...LIVING_NAMES.filter((n) => n !== 'Michael Sullivan'), 'Daniel Eze'];
let hidden: Client, shown: Client;

const connect = async (includeLiving?: boolean) => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'recordsift-test', version: '0.0.0' });
  await Promise.all([buildServer({ dbPath, includeLiving }).connect(a), c.connect(b)]);
  return c;
};
const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, data: r.structuredContent as any, text: (r.content as any[])[0].text as string };
};
/** No living person's name appears anywhere in what was sent. */
const assertNoLivingNames = (text: string) => { for (const n of UNIQUE_LIVING_NAMES) assert.equal(text.includes(n), false, `"${n}" leaked`); };

before(async () => {
  const db = openDb(dbPath);
  commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'ds_test'), { id: 'ds_test', name: 'Test import', kind: 'import' });
  db.close();
  hidden = await connect();
  shown = await connect(true);
});
after(async () => { await hidden.close(); await shown.close(); rmSync(dir, { recursive: true, force: true }); });

test('the living index applies the shared 110-year rule to every person', () => {
  const db = openDb(dbPath, { readOnly: true });
  const idx = livingIndex(db, 'ds_test');
  assert.deepEqual([...idx.people.keys()].sort(), [...LIVING].sort());
  assert.deepEqual([...idx.people.values()].map((n) => n[0]).sort(), [...LIVING_NAMES].sort());
  assert.deepEqual(idx.people.get('ds_test:I19'), ['Daniel Okafor', 'Daniel Eze'], 'alternate names are known, so they can be removed from sentences too');
  // A family record is withheld when any partner in it is possibly living.
  assert.deepEqual([...idx.families].sort(), ['ds_test:fam:F0', 'ds_test:fam:F12']);
  // Asking about one person at a time gives the same answer as asking about all 30 together.
  for (const r of db.prepare('SELECT id FROM persons').all() as { id: string }[]) assert.equal(livingAmong(db, [r.id]).has(r.id), idx.people.has(r.id), r.id);
  // Far enough in the future nobody in the demo is possibly living except those with no usable birth date.
  const later = livingIndex(db, 'ds_test', new Date(Date.UTC(2200, 0, 1)));
  assert.ok(later.people.size < idx.people.size);
  for (const id of later.people.keys()) assert.equal(personDoc(db, id).doc.events.some((e) => e.tag === 'BIRT' && e.date?.hi != null), false);
  db.close();
});

test('opt-in is explicit: only a clear yes turns it on', () => {
  for (const v of [undefined, '', 'false', '0', 'no', '${user_config.include_living}', ' ']) assert.equal(envIncludeLiving(v as string), false, String(v));
  for (const v of ['true', '1', 'TRUE', 'yes', ' true ']) assert.equal(envIncludeLiving(v), true, v);
});

test('asking about a possibly-living person is refused with the rule and how to change it', async () => {
  for (const [tool, args] of [
    ['get_person', { person_id: LIVING[0] }], ['get_family', { person_id: LIVING[0] }], ['get_timeline', { person_id: LIVING[0] }],
    ['get_sources', { person_id: LIVING[0] }], ['get_sources', { event_id: `${LIVING[0]}:e0` }], ['get_sources', { event_id: 'ds_test:fam:F12:e0' }],
    ['find_relationship', { person_a: 'ds_test:I9', person_b: LIVING[3] }], ['find_research_gaps', { root_person_id: LIVING[0] }],
  ] as const) {
    const r = await call(hidden, tool, args);
    assert.equal(r.isError, true, tool);
    assert.equal(r.data.error.code, 'possibly_living', tool);
    assert.match(r.data.error.message, /may still be living.*110 years.*Include possibly-living people/s);
    assertNoLivingNames(r.text);
  }
  // Unknown ids still report not_found rather than hinting at who is living.
  assert.equal((await call(hidden, 'get_person', { person_id: 'ds_test:nobody' })).data.error.code, 'not_found');
});

test('search leaves possibly-living matches out and says how many', async () => {
  const r = await call(hidden, 'search_people', { query: 'Okafor' });
  assert.equal(r.isError, false);
  assert.equal(r.data.total, 4);
  assert.deepEqual(r.data.results.map((x: any) => x.person.name).sort(), ['Chinedu Okafor', 'Zoë Lindqvist']);
  assert.equal(r.data.privacy.withheldMatches, 2);
  assert.match(r.data.privacy.explanation, /2 matching people were withheld as possibly living/);
  assertNoLivingNames(r.text);
  // The page is filled from further down the ranking instead of coming back short.
  const one = await call(hidden, 'search_people', { query: 'Sullivan', limit: 3 });
  assert.equal(one.data.results.length, 3);
  assertNoLivingNames(one.text);
  const all = await call(shown, 'search_people', { query: 'Okafor' });
  assert.equal(all.data.results.length, 4);
  assert.equal(all.data.privacy.possiblyLiving, 'included by the database owner');
});

test('relatives of a deceased person: living ones are an id marked withheld, nothing else', async () => {
  const fam = await call(hidden, 'get_family', { person_id: 'ds_test:I17' });
  const kids = fam.data.partnerships[0].children.map((c: any) => c.person);
  assert.deepEqual(kids, [{ id: 'ds_test:I18', withheld: 'possibly living' }, { id: 'ds_test:I19', withheld: 'possibly living' }]);
  assert.equal(fam.data.partnerships[0].partners[0].name, 'Zoë Lindqvist', 'the deceased partner is still returned');
  assert.equal(fam.data.partnerships[0].events.length, 1, 'the marriage of two deceased people is still returned');
  assert.equal(fam.data.privacy.withheldPeople, 2);
  assertNoLivingNames(fam.text);

  const person = await call(hidden, 'get_person', { person_id: 'ds_test:I17' });
  assert.equal(person.data.person.ref.name, 'Chinedu Okafor');
  assertNoLivingNames(person.text);

  const tl = await call(hidden, 'get_timeline', { person_id: 'ds_test:I17', include_relatives: true });
  const lanes = tl.data.lanes.filter((l: any) => l.person.withheld);
  assert.deepEqual(lanes.map((l: any) => l.personId), ['ds_test:I18', 'ds_test:I19']);
  assert.ok([...tl.data.events, ...tl.data.undated].every((e: any) => !LIVING.includes(e.ownerId)), 'their events are dropped');
  assert.ok(tl.data.privacy.withheldFacts > 0);
  assertNoLivingNames(tl.text);
  const open = await call(shown, 'get_timeline', { person_id: 'ds_test:I17', include_relatives: true });
  assert.ok(open.data.events.length + open.data.undated.length > tl.data.events.length + tl.data.undated.length);
});

test('a family record with a possibly-living partner: its events are dropped for the deceased child too', async () => {
  // I2's parents (I30, I31) have no dates at all, so they count as possibly living and their family F0 is withheld.
  const fam = await call(hidden, 'get_family', { person_id: 'ds_test:I2' });
  assert.deepEqual(fam.data.parents.map((p: any) => p.person), [{ id: 'ds_test:I30', withheld: 'possibly living' }, { id: 'ds_test:I31', withheld: 'possibly living' }]);
  assertNoLivingNames(fam.text);
});

test('relationship paths through a possibly-living person keep the structure and lose the name', async () => {
  const db = openDb(dbPath, { readOnly: true });
  const idx = livingIndex(db, 'ds_test');
  // Synthetic result shaped like find_relationship, so the test does not depend on the demo having such a path.
  const r = redact({
    a: { id: 'ds_test:I9', name: 'Mary Sullivan' },
    people: { 'ds_test:I18': { id: 'ds_test:I18', name: 'Adaeze Okafor', birth: { raw: '1932' } }, 'ds_test:I9': { id: 'ds_test:I9', name: 'Mary Sullivan' } },
    relationships: [{ term: "Mary Sullivan is Adaeze Okafor's cousin", via: ['Adaeze Okafor'], steps: [{ from: 'ds_test:I9', to: 'ds_test:I18', explanation: 'Adaeze Okafor is recorded as a child of Mary Sullivan in family @F1@ (link type: birth).' }] }],
    events: [{ id: 'ds_test:I18:e0', ownerKind: 'person', ownerId: 'ds_test:I18', place: { id: 'pl1', raw: 'Lagos' }, citations: [{ sourceId: 's1' }] }, { id: 'ds_test:I9:e0', ownerKind: 'person', ownerId: 'ds_test:I9', place: { id: 'pl2', raw: 'Cork' }, citations: [{ sourceId: 's2' }] }],
    sources: { s1: { id: 's1', title: 'Birth certificate of a living person' }, s2: { id: 's2', title: 'Parish register' } },
    places: { pl1: { id: 'pl1', raw: 'Lagos' }, pl2: { id: 'pl2', raw: 'Cork' } },
  }, idx);
  assert.deepEqual(r.value.people['ds_test:I18'], { id: 'ds_test:I18', withheld: 'possibly living' } as any);
  assert.equal(r.value.relationships[0].term, `Mary Sullivan is ${PLACEHOLDER}'s cousin`);
  assert.deepEqual(r.value.relationships[0].via, [PLACEHOLDER]);
  assert.match(r.value.relationships[0].steps[0].explanation, /^\[possibly living person\] is recorded as a child of Mary Sullivan/);
  assert.equal(r.value.relationships[0].steps[0].to, 'ds_test:I18', 'ids stay so the path can still be drawn');
  assert.deepEqual(r.value.events.map((e) => e.id), ['ds_test:I9:e0']);
  assert.deepEqual(Object.keys(r.value.sources), ['s2'], 'a source only the dropped fact cited is dropped');
  assert.deepEqual(Object.keys(r.value.places), ['pl2']);
  assert.deepEqual([r.people, r.facts], [1, 1]);
  assertNoLivingNames(JSON.stringify(r.value));
  db.close();
});

test('research gaps: findings about possibly-living people are dropped whole and counted', async () => {
  const h = await call(hidden, 'find_research_gaps', {});
  const s = await call(shown, 'find_research_gaps', {});
  assert.ok(h.data.privacy.withheldFindings > 0);
  assert.equal(h.data.total + h.data.privacy.withheldFindings, s.data.total);
  assert.ok(h.data.findings.every((f: any) => !f.personIds.some((id: string) => LIVING.includes(id))));
  assert.ok(Object.keys(h.data.people).every((id) => !LIVING.includes(id)));
  assert.ok(Object.values(h.data.facts).every((f: any) => !LIVING.includes(f.ownerId)));
  assert.equal(Object.values(h.data.countsByRule as Record<string, number>).reduce((a, b) => a + b, 0), h.data.total);
  assertNoLivingNames(h.text);
});

test('sources: citations owned by possibly-living people are not listed', async () => {
  const db = openDb(dbPath, { readOnly: true });
  const sources = (db.prepare('SELECT id FROM sources').all() as { id: string }[]).map((r) => r.id);
  db.close();
  for (const id of sources) {
    const h = await call(hidden, 'get_sources', { source_id: id });
    assert.equal(h.isError, false);
    assert.ok(h.data.citedBy.every((c: any) => !LIVING.includes(c.ownerId)), id);
    const s = await call(shown, 'get_sources', { source_id: id });
    assert.equal(h.data.citedBy.length + h.data.privacy.withheldFacts, s.data.citedBy.length);
  }
});

test('every tool result says it went to the AI provider and whether living people were withheld', async () => {
  const calls: [string, Record<string, unknown>][] = [
    ['list_datasets', {}], ['search_people', { query: 'Sullivan' }], ['get_person', { person_id: 'ds_test:I9' }], ['get_family', { person_id: 'ds_test:I9' }],
    ['get_timeline', { person_id: 'ds_test:I9' }], ['get_sources', { person_id: 'ds_test:I9' }], ['find_relationship', { person_a: 'ds_test:I9', person_b: 'ds_test:I17' }], ['find_research_gaps', {}],
  ];
  for (const [tool, args] of calls) {
    const h = await call(hidden, tool, args);
    assert.equal(h.isError, false, tool);
    assert.match(h.data.notice, /sent to your AI provider/, tool);
    assert.match(h.data.notice, /People who may still be living are withheld/, tool);
    assertNoLivingNames(h.text);
    const s = await call(shown, tool, args);
    assert.match(s.data.notice, /sent to your AI provider/, tool);
    assert.match(s.data.notice, /chose to include people who may still be living/, tool);
  }
  assert.match(hidden.getInstructions() ?? '', /withheld by default/);
});
