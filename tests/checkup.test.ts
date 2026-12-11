// Tree checkup: report numbers on the demo file (verified by hand against fixtures/demo.ged), review marks
// surviving a re-import, and the research to-do export (privacy mask, possibly-living exclusion).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb, commitImport, deleteDataset } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { checkup, researchLog, setFactReview, setFindingReview, personFactReviews, setHomePerson, getHomePerson, carryReviews, clearOrphans, purgeDeletedDatasets } from '../src/core/checkup.ts';
import { formatResearchLog, type LogMask } from '../src/core/checkupText.ts';
import { makeMask } from '../web/src/mask.ts';
import { createApp } from '../src/server/http.ts';

const DEMO = readFileSync(new URL('../fixtures/demo.ged', import.meta.url), 'utf8');
const importText = (db: ReturnType<typeof openDb>, text: string, id = 'demo') =>
  commitImport(db, parseGedcom(Buffer.from(text), 'demo.ged', id), { id, name: 'Demo', kind: id === 'demo' ? 'demo' : 'import' });
const demoDb = () => { const db = openDb(':memory:'); importText(db, DEMO); return db; };

test('report numbers on the demo file', () => {
  const db = demoDb();
  const r = checkup(db, { datasetId: 'demo' });
  // demo.ged has 56 level-1 event lines: 46 under INDI records and 10 (9 MARR, 1 DIV) under FAM records.
  // 10 of them have a level-2 SOUR line. 10 / 56 = 17.86%, shown as 18%.
  assert.deepEqual({ total: r.facts.total, cited: r.facts.cited, uncited: r.facts.uncited, pct: r.facts.citedPercent, onPeople: r.facts.onPeople, onFamilies: r.facts.onFamilies, people: r.facts.people, families: r.facts.families },
    { total: 56, cited: 10, uncited: 46, pct: 18, onPeople: 46, onFamilies: 10, people: 30, families: 12 });
  assert.equal(r.facts.total, r.facts.cited + r.facts.uncited);
  // One conflict (Mary Sullivan, I9: births 1879 and ABT 1880), one chronology finding (John Sullivan, I3: burial
  // 1914 before death 1915), two parent-age findings for I28 (father born 1875, child 1885; and, as doubtful, mother born ABT 1880). No reused given names.
  assert.deepEqual(r.findings.byRule, {
    conflicting_values: { total: 1, open: 1 }, chronology: { total: 1, open: 1 }, parent_child_dates: { total: 2, open: 2 }, reused_given_name: { total: 0, open: 0 },
  });
  assert.equal(r.headline, '56 facts, 18% cite a source, 3 date checks need review');
  assert.deepEqual(r.findings.groups.map((g) => g.personId).sort(), ['demo:I28', 'demo:I3', 'demo:I9']);
  const conflict = r.findings.groups.find((g) => g.personId === 'demo:I9')!.findings[0];
  assert.deepEqual(conflict.factIds.map((id) => r.factsById[id].date?.raw), ['1879', 'ABT 1880'], 'both values are kept side by side');
  assert.ok(conflict.factIds.every((id) => r.factsById[id].citations === 1));
  assert.equal(r.people['demo:I9'].name, 'Mary Sullivan');
  // every denominator is spelled out
  assert.match(r.facts.definitions.join(' '), /46 facts on 30 people and 10 facts on 12 family records/);
  assert.match(r.facts.definitions.join(' '), /10 of 56/);
  assert.match(r.facts.definitions.join(' '), /not a score/);
  assert.ok(!('score' in r) && !('quality' in r));
  // no home person yet: no per-generation rows
  assert.equal(r.homePersonId, null);
  assert.deepEqual(r.generations, []);
});

test('what the file did not carry is counted from the import summary only', () => {
  const r = checkup(demoDb(), { datasetId: 'demo' });
  // demo.ged: one OBJE record (line 450), one date phrase the parser keeps as written (line 295),
  // and five uninterpreted structures: SUBM, REPO, INDI._UID, INDI.CHAN, INDI._MILT.
  assert.equal(r.dropped.mediaRecords, 1);
  assert.equal(r.dropped.mediaLinks, 0);
  assert.equal(r.dropped.unparsedDates, 1);
  assert.equal(r.dropped.unresolvedPointers, 0);
  assert.equal(r.dropped.skippedLines, 0);
  assert.deepEqual(r.dropped.uninterpretedTags.map((t) => `${t.path}:${t.count}`), ['INDI.CHAN:1', 'INDI._MILT:1', 'INDI._UID:1', 'REPO:1', 'SUBM:1']);
  assert.equal(r.dropped.uninterpretedTotal, 5);
  assert.match(r.dropped.basis, /present in this file/);

  const db = openDb(':memory:');
  importText(db, '0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME A /B/\n1 OBJE @M1@\n1 FAMS @F404@\n1 BIRT\n2 DATE sometime in spring\n0 @M1@ OBJE\n1 FILE a.jpg\n0 TRLR\n', 't');
  const d = checkup(db, { datasetId: 't' }).dropped;
  assert.deepEqual([d.mediaRecords, d.mediaLinks, d.unparsedDates, d.unresolvedPointers], [1, 1, 1, 1]);
});

test('citations on a whole person or family are counted apart from fact citations, not hidden', () => {
  // Gramps writes most citations at level 1, on the person or family record, not under a fact.
  const db = openDb(':memory:');
  importText(db, '0 HEAD\n1 CHAR UTF-8\n0 @S1@ SOUR\n1 TITL Register\n' +
    '0 @I1@ INDI\n1 NAME A /B/\n1 SOUR @S1@\n1 BIRT\n2 DATE 1900\n1 FAMS @F1@\n' +
    '0 @I2@ INDI\n1 NAME C /B/\n1 BIRT\n2 DATE 1901\n1 FAMS @F1@\n' +
    '0 @F1@ FAM\n1 HUSB @I1@\n1 WIFE @I2@\n1 SOUR @S1@\n1 MARR\n2 DATE 1925\n0 TRLR\n', 't');
  const r = checkup(db, { datasetId: 't' });
  assert.equal(r.facts.cited, 0, 'still only fact-level citations count as citing a fact');
  assert.deepEqual(r.facts.onWholeRecord, { people: 1, families: 1 });
  assert.equal(r.headline, '3 facts, 0% cite a source directly, 2 records cite one as a whole, 0 date checks need review');
  assert.match(r.facts.definitions[1], /1 person and 1 family record have a citation attached to the whole record/);
  // a file without whole-record citations keeps the short headline
  assert.equal(checkup(demoDb(), { datasetId: 'demo' }).facts.onWholeRecord.people, 0);
});

test('home person is stored per dataset and is the default root for the per-generation counts', () => {
  const db = demoDb();
  assert.throws(() => setHomePerson(db, 'demo', 'other:I1'), /not in this dataset/);
  setHomePerson(db, 'demo', 'demo:I16');
  assert.equal(getHomePerson(db, 'demo'), 'demo:I16');
  const r = checkup(db, { datasetId: 'demo' });
  assert.equal(r.rootId, 'demo:I16');
  // I16 (Patrick Joseph Sullivan): 1 birth, plus marriage and divorce in F9 and marriage in F10; none cited.
  assert.deepEqual(r.generations[0], { generation: 0, label: 'Home person', people: 1, facts: 4, cited: 0, uncited: 4 });
  // Parents I10 and I12: one birth each and their marriage in F7; none cited.
  assert.deepEqual(r.generations[1], { generation: 1, label: 'Parents', people: 2, facts: 3, cited: 0, uncited: 3 });
  assert.deepEqual(r.generations.map((g) => [g.label, g.people]), [['Home person', 1], ['Parents', 2], ['Grandparents', 4], ['Great-grandparents', 2], ['2x great-grandparents', 2]]);
  for (const g of r.generations) assert.equal(g.facts, g.cited + g.uncited);
  // a different root can be asked for without changing the stored home person
  assert.equal(checkup(db, { datasetId: 'demo', rootId: 'demo:I9' }).generations[0].facts > 0, true);
  assert.equal(getHomePerson(db, 'demo'), 'demo:I16');
  assert.throws(() => checkup(db, { datasetId: 'demo', rootId: 'nope' }), /not in this dataset/);
});

test('review marks survive a re-import; marks whose fact is gone are listed as orphaned', () => {
  const db = demoDb();
  setHomePerson(db, 'demo', 'demo:I16');
  const before = checkup(db, { datasetId: 'demo' });
  const chrono = before.findings.groups.find((g) => g.personId === 'demo:I3')!.findings[0];
  const conflict = before.findings.groups.find((g) => g.personId === 'demo:I9')!.findings[0];
  const birth1879 = conflict.factIds[0];
  const burial = chrono.factIds[0];
  assert.equal(before.factsById[burial].tag, 'BURI');
  setFactReview(db, birth1879, { status: 'proven', note: '  Baptism register\n seen  ' });
  setFactReview(db, burial, { status: 'working_theory', note: 'Check the cemetery ledger' });
  setFindingReview(db, 'demo', chrono.key, { status: 'reviewed_fine', note: 'Burial year is a typo' });
  setFindingReview(db, 'demo', conflict.key, { status: 'intentional' });
  assert.throws(() => setFindingReview(db, 'demo', 'no-such-key', { status: 'intentional' }), /no longer reported/);
  assert.throws(() => setFactReview(db, 'demo:I9:e99', { status: 'proven' }), /No event/);

  const marked = checkup(db, { datasetId: 'demo' });
  assert.deepEqual(marked.review.statusCounts, { unreviewed: 54, working_theory: 1, proven: 1, disproven: 0 });
  assert.equal(marked.headline, '56 facts, 18% cite a source, 2 date checks need review', 'a finding marked fine no longer counts as open');
  assert.equal(marked.findings.open, 2);
  assert.deepEqual(personFactReviews(db, 'demo:I9').reviews[birth1879], { eventId: birth1879, status: 'proven', note: 'Baptism register seen' });

  // The same tree exported again: Mary gains an occupation ahead of her births (every later fact id shifts),
  // and John's burial year is corrected, so that fact and the chronology finding no longer exist.
  const changed = DEMO.replace('1 NAME Mary /Sullivan/\n', '1 NAME Mary /Sullivan/\n1 OCCU Seamstress\n').replace('1 BURI\n2 DATE 1914', '1 BURI\n2 DATE 1916');
  assert.notEqual(changed, DEMO);
  importText(db, changed);
  const after = checkup(db, { datasetId: 'demo' });
  assert.equal(after.facts.total, 57);
  assert.equal(after.homePersonId, 'demo:I16', 'home person kept');
  const maryBirth = Object.values(after.factsById).find((f) => f.ownerId === 'demo:I9' && f.date?.raw === '1879')!;
  assert.notEqual(maryBirth.id, birth1879, 'the fact id moved');
  assert.deepEqual(personFactReviews(db, 'demo:I9').reviews[maryBirth.id], { eventId: maryBirth.id, status: 'proven', note: 'Baptism register seen' });
  assert.equal(after.findings.groups.find((g) => g.personId === 'demo:I9')!.findings[0].status, 'intentional');
  assert.deepEqual(after.review.statusCounts, { unreviewed: 56, working_theory: 0, proven: 1, disproven: 0 });
  assert.deepEqual(after.review.orphanedFacts.map((o) => [o.record, o.status, o.note, o.label, o.personId]), [['I3', 'working_theory', 'Check the cemetery ledger', 'Burial, 1914, Boston, Suffolk, Massachusetts, USA', 'demo:I3']]);
  assert.deepEqual(after.review.orphanedFindings.map((o) => [o.record, o.status, o.note]), [['I3', 'reviewed_fine', 'Burial year is a typo']]);
  assert.equal(after.review.orphanedTotal, 2);
  assert.equal(researchLog(db, { datasetId: 'demo', includeLiving: true }).meta.workingTheories, 0, 'an orphaned mark is not exported as a live to-do');

  // Setting a mark back to the default with no note stores nothing.
  setFactReview(db, maryBirth.id, { status: 'unreviewed' });
  assert.equal(Number((db.prepare('SELECT count(*) n FROM fact_review').get() as any).n), 1);
  assert.deepEqual(clearOrphans(db, 'demo'), { removed: 2 });
  assert.equal(checkup(db, { datasetId: 'demo' }).review.orphanedTotal, 0);
});

test('marks can be copied to a later export that got a new dataset id, and go when their dataset is deleted', () => {
  const db = demoDb();
  const r = checkup(db, { datasetId: 'demo' });
  const conflict = r.findings.groups.find((g) => g.personId === 'demo:I9')!.findings[0];
  setFactReview(db, conflict.factIds[1], { status: 'disproven', note: 'Census age is rounded' });
  setFindingReview(db, 'demo', conflict.key, { status: 'reviewed_fine' });
  setHomePerson(db, 'demo', 'demo:I9');
  importText(db, DEMO.replace('1 NAME Mary /Sullivan/\n', '1 NAME Mary /Sullivan/\n1 OCCU Seamstress\n'), 'ds_later');
  assert.deepEqual(checkup(db, { datasetId: 'ds_later' }).review.copyFrom.map((d) => d.id), ['demo']);
  assert.deepEqual(carryReviews(db, 'demo', 'ds_later'), { copied: 2, orphaned: 0 });
  const later = checkup(db, { datasetId: 'ds_later' });
  assert.equal(later.review.statusCounts.disproven, 1);
  assert.equal(later.homePersonId, 'ds_later:I9');
  assert.equal(later.findings.groups.find((g) => g.personId === 'ds_later:I9')!.findings[0].status, 'reviewed_fine');
  assert.deepEqual(carryReviews(db, 'demo', 'ds_later'), { copied: 0, orphaned: 0 }, 'copying twice changes nothing');

  deleteDataset(db, 'demo');
  purgeDeletedDatasets(db);
  assert.equal(Number((db.prepare(`SELECT count(*) n FROM fact_review WHERE dataset_id = 'demo'`).get() as any).n), 0);
  assert.equal(Number((db.prepare(`SELECT count(*) n FROM settings WHERE key = 'checkup.home.demo'`).get() as any).n), 0);
  assert.equal(checkup(db, { datasetId: 'ds_later' }).review.statusCounts.disproven, 1, 'other datasets keep their marks');
});

// A dead person and a possibly-living person, each with two differing births, plus a formula-shaped note.
const LIVING = `0 HEAD
1 CHAR UTF-8
0 @D1@ INDI
1 NAME Agnes /Thornbury/
1 BIRT
2 DATE 1850
2 PLAC Whitby, Yorkshire, England
1 BIRT
2 DATE 1852
2 PLAC Whitby, Yorkshire, England
1 DEAT
2 DATE 1921
0 @L1@ INDI
1 NAME Jordan /Thornbury/
1 BIRT
2 DATE 1990
2 PLAC Leeds, Yorkshire, England
1 BIRT
2 DATE 1991
2 PLAC Leeds, Yorkshire, England
1 RESI
2 DATE 2015
2 PLAC Leeds, Yorkshire, England
0 @U1@ INDI
1 NAME Unknown /Dates/
1 OCCU Weaver
0 TRLR
`;

test('research to-do: open findings and working theories, possibly-living people left out by default', () => {
  const db = openDb(':memory:');
  importText(db, LIVING, 't');
  const now = new Date('2026-06-01T00:00:00Z');
  const r = checkup(db, { datasetId: 't' });
  const facts = (owner: string, tag: string) => Object.values(r.factsById).filter((f) => f.ownerId === owner && f.tag === tag);
  setFactReview(db, facts('t:D1', 'BIRT')[0].id, { status: 'working_theory', note: '=HYPERLINK("http://x") parish register, Whitby' });
  setFactReview(db, 't:L1:e2', { status: 'working_theory', note: 'ask Jordan' });
  setFactReview(db, 't:U1:e0', { status: 'working_theory' }); // no birth, no death: possibly living
  setFactReview(db, facts('t:D1', 'BIRT')[1].id, { status: 'proven' }); // proven facts are not to-dos

  const log = researchLog(db, { datasetId: 't', now });
  assert.deepEqual(log.rows.map((x) => [x.personId, x.kind]), [['t:D1', 'finding'], ['t:D1', 'working_theory']]);
  assert.deepEqual(log.meta, { datasetName: 'Demo', datasetKind: 'import', generatedOn: '2026-06-01', includeLiving: false, excludedLiving: 3, open: 1, workingTheories: 1 });
  assert.equal(log.rows[0].personXref, '@D1@');
  assert.ok(!JSON.stringify(log).includes('Jordan'), 'nothing about a possibly-living person leaves the server by default');

  const all = researchLog(db, { datasetId: 't', includeLiving: true, now });
  assert.deepEqual(all.rows.map((x) => x.personId), ['t:D1', 't:D1', 't:L1', 't:L1', 't:U1']);
  assert.equal(all.meta.excludedLiving, 0);

  // a finding marked as reviewed is no longer open
  setFindingReview(db, 't', r.findings.groups.find((g) => g.personId === 't:D1')!.findings[0].key, { status: 'reviewed_fine' });
  assert.deepEqual(researchLog(db, { datasetId: 't', now }).rows.map((x) => x.kind), ['working_theory']);
});

test('research to-do export: CSV and Markdown, plain and through the privacy mask', () => {
  const db = openDb(':memory:');
  importText(db, LIVING, 't');
  const now = new Date('2026-06-01T00:00:00Z');
  setFactReview(db, 't:D1:e0', { status: 'working_theory', note: '=HYPERLINK("http://x") parish register, Whitby' });
  const { rows, meta } = researchLog(db, { datasetId: 't', now });

  const csv = formatResearchLog(rows, meta, makeMask(false), 'csv');
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], '"person_id","person","type","fact","also_involves","look_for","status","note"');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^"t:D1","Agnes Thornbury","Conflicting facts","Birth 1850, Whitby, Yorkshire, England \(no source cited\) \| Birth 1852, Whitby, Yorkshire, England \(no source cited\)","","Compare the source behind each value\..*","Needs research",""$/);
  assert.match(lines[2], /"Working theory","'=HYPERLINK\(""http:\/\/x""\) parish register, Whitby"$/, 'a note that looks like a formula is neutralised');

  const md = formatResearchLog(rows, meta, makeMask(false), 'md');
  assert.match(md, /^# Research to-do\n/);
  assert.match(md, /## Agnes Thornbury \(t:D1\)/);
  assert.match(md, /- \[ \] \*\*Conflicting facts\*\* \(Needs research\)\n {2}- Fact: Birth 1850, Whitby, Yorkshire, England \(no source cited\)/);
  assert.match(md, /left out \(1 item not listed\)/);
  assert.match(md, /Look for: Look for a source that proves or disproves this fact\. No source is cited for it yet\./);
  assert.ok(!md.includes('Jordan'));

  const mask: LogMask = makeMask(true);
  for (const format of ['csv', 'md'] as const) {
    const out = formatResearchLog(rows, meta, mask, format);
    for (const secret of ['Agnes', 'Thornbury', 'Whitby', 'Yorkshire', 'parish register', 'HYPERLINK']) assert.ok(!out.includes(secret), `${format} leaks ${secret}`);
    assert.match(out, /Person [0-9A-Z]{6}/);
    assert.match(out, /Place [0-9A-Z]{6}/);
    assert.ok(out.includes('t:D1'), 'stable person ids stay so the log can be matched back to the tree');
    assert.ok(out.includes('1850'), 'years stay in privacy mode');
  }
  assert.match(formatResearchLog(rows, meta, mask, 'md'), /Privacy mode was on/);
  assert.match(formatResearchLog([], { ...meta, open: 0, workingTheories: 0 }, mask, 'md'), /Nothing to list\./);
});

test('checkup endpoints', async () => {
  const db = demoDb();
  const app = createApp({ db });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const port = (app.server.address() as AddressInfo).port;
  app.allowPort(port);
  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'x-recordsift-client': '1', ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
  try {
    const r = await call('GET', '/api/checkup?dataset=demo');
    assert.equal(r.status, 200);
    assert.equal(r.body.headline, '56 facts, 18% cite a source, 3 date checks need review');
    assert.equal((await call('GET', '/api/checkup?dataset=nope')).status, 404);
    assert.equal((await call('PUT', '/api/checkup/home', { dataset: 'demo', personId: 'demo:I16' })).body.homePersonId, 'demo:I16');
    assert.equal((await call('GET', '/api/checkup?dataset=demo')).body.generations.length, 5);
    assert.equal((await call('PUT', '/api/checkup/fact', { eventId: 'demo:I9:e0', status: 'sure' })).status, 400, 'only the four statuses are accepted');
    assert.deepEqual((await call('PUT', '/api/checkup/fact', { eventId: 'demo:I9:e0', status: 'working_theory', note: 'x' })).body, { eventId: 'demo:I9:e0', status: 'working_theory', note: 'x' });
    assert.equal((await call('GET', `/api/checkup/facts?person=${encodeURIComponent('demo:I9')}`)).body.reviews['demo:I9:e0'].status, 'working_theory');
    const key = r.body.findings.groups[0].findings[0].key;
    assert.equal((await call('PUT', '/api/checkup/finding', { dataset: 'demo', key, status: 'intentional', note: 'n' })).body.status, 'intentional');
    assert.equal((await call('PUT', '/api/checkup/finding', { dataset: 'demo', key: 'x', status: 'intentional' })).status, 404);
    const log = await call('GET', '/api/checkup/log?dataset=demo&includeLiving=1');
    assert.equal(log.body.meta.open, 3);
    assert.equal(log.body.meta.workingTheories, 1);
    assert.deepEqual((await call('POST', '/api/checkup/orphans/clear', { dataset: 'demo' })).body, { removed: 0 });
    assert.equal((await call('POST', '/api/checkup/carry', { from: 'demo', to: 'demo' })).status, 400);
  } finally { app.server.close(); }
});
