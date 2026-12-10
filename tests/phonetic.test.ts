import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, commitImport, deleteDataset } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { daitchMokotoff, phoneticCodes, nameWords } from '../src/core/phonetic.ts';
import * as S from '../src/core/service.ts';

const dm = (w: string) => daitchMokotoff(w).join(' ');

test('Daitch-Mokotoff: examples published with the coding chart', () => {
  // Avotaynu / JewishGen examples
  assert.equal(dm('Augsburg'), '054795');
  assert.equal(dm('Topf'), '370000');
  assert.equal(dm('Mannheim'), '665600', 'double N is coded once');
  assert.equal(dm('Kleinman'), '586660', 'NM is always 66');
  assert.equal(dm('Berlin'), '798600');
  assert.equal(dm('Golubitsa'), '587400');
  assert.equal(dm('Pshemeshil'), '746480');
  assert.equal(dm('Rosokhovatsets'), '945744');
  assert.equal(dm('Tsenyuv'), '467000');
  // Pairs that the chart is designed to bring together
  assert.equal(dm('Lewinsky'), '876450');
  assert.equal(dm('Levinski'), '876450');
  assert.equal(dm('Szlamawicz'), '486740');
  assert.equal(dm('Shlamovitz'), '486740');
  assert.equal(dm('Moskowitz'), dm('Moskovitz'));
  assert.equal(dm('Lipshitz'), '874400');
  assert.equal(dm('Washington'), '746536');
});

test('Daitch-Mokotoff: branching codes (CH, CK, C, J, RZ, RS, ą, ę, ţ)', () => {
  assert.equal(dm('Auerbach'), '097400 097500', 'CH is KH (5) or TCH (4)');
  assert.equal(dm('Ohrbach'), '097400 097500', 'H before a consonant is not coded');
  assert.equal(dm('Chernowitz'), '496740 596740');
  assert.equal(dm('Lippszyc'), '874400 874500', 'C is K (5) or TZ (4)');
  assert.equal(dm('Holubica'), '587400 587500');
  assert.equal(dm('Ceniow'), '467000 567000');
  assert.equal(dm('Jackson'), '145460 154600 445460 454600', 'J is Y (1) or DZH (4); CK is K (5) or TSK (45)');
  assert.equal(dm('Peters'), '734000 739400', 'RS is RTZ (94) or ZH (4)');
  assert.equal(dm('Peterson'), '734600 739460');
  assert.equal(dm('Przemysl'), '746480 794648', 'RZ is RTZ (94) or ZH (4)');
  assert.equal(dm('Schwarzenegger'), '474659 479465');
  assert.equal(dm('Halberstadt'), '587433 587943');
  assert.equal(dm('Rosochowaciec'), '944744 944745 944754 944755 945744 945745 945754 945755', 'three two-way letters give eight codes');
  // Polish nasal vowels are a nasal (6) or silent before a consonant.
  assert.equal(dm('Dąbrowski'), '367974 379745');
  assert.ok(daitchMokotoff('Dąbrowski').includes(dm('Dombrowski')));
  assert.ok(daitchMokotoff('Dąbrowski').includes(dm('Dabrowski')));
  assert.equal(dm('Wałęsa'), '784000 786400');
  // Romanian t-cedilla (and the comma-below form) is T (3) or TS (4).
  assert.equal(dm('Ţurcanu'), '394600 395600 494600 495600');
  assert.equal(dm('Țurcanu'), dm('Ţurcanu'));
});

test('Daitch-Mokotoff: rules of the chart', () => {
  assert.equal(dm('Sullivan'), '487600');
  assert.equal(dm('Sullavan'), '487600', 'vowels after the first letter are not coded');
  assert.equal(dm('Nowak'), dm('Novak'), 'W and V share a code');
  assert.equal(dm('Lindqvist'), dm('Lindkvist'), 'Q and K share a code');
  assert.equal(dm('Seán'), dm('Sean'), 'other accents are dropped');
  assert.equal(dm('Strauß'), dm('Strauss'));
  assert.equal(dm('Łucja'), dm('Lucja'));
  assert.equal(dm('A'), '000000');
  assert.equal(dm('Lee'), '800000');
  assert.deepEqual(daitchMokotoff(''), []);
  assert.deepEqual(daitchMokotoff('1880 --'), []);
  assert.ok(daitchMokotoff('Cchcckjrzcchrsckj'.repeat(8)).length <= 64, 'branching is bounded');
  for (const c of daitchMokotoff('Schtschurowskij')) assert.match(c, /^\d{6}$/);
});

test('qu/kv spelling fold and name words', () => {
  assert.notEqual(dm('Lindquist'), dm('Lindqvist'), 'the standard table keeps these apart');
  assert.ok(phoneticCodes('Lindquist').includes(dm('Lindqvist')), 'the fold adds the kv reading');
  assert.deepEqual(phoneticCodes('Lindqvist'), ['863574'], 'names without "qu" get no extra code');
  assert.deepEqual(nameWords("Mary Ann O'Sullivan-Daly"), ['mary', 'ann', 'sullivan', 'daly'], 'single letters are skipped');
  assert.deepEqual(phoneticCodes('Mary Sullivan'), ['487600', '690000']);
});

const variants = readFileSync(new URL('../fixtures/name-variants.ged', import.meta.url));
function setup(path = ':memory:') {
  const db = openDb(path);
  commitImport(db, parseGedcom(variants, 'name-variants.ged', 'nv'), { id: 'nv', name: 'Variants', kind: 'import' });
  return db;
}
const names = (r: ReturnType<typeof S.searchPeople>) => r.results.map((x) => x.person.name);

test('search with similar spellings finds variants and ranks exact matches first', () => {
  const db = setup();
  const s = (query: string, phonetic = true) => S.searchPeople(db, { datasetId: 'nv', query, phonetic });

  assert.deepEqual(names(s('Sullivan', false)), ["Aoife O'Sullivan", 'Aoife Sullivan'], 'off by default: exact only');
  assert.equal(s('Sullivan', false).phonetic, false);
  const sul = s('Sullivan');
  assert.equal(sul.phonetic, true);
  assert.deepEqual(names(sul), ["Aoife O'Sullivan", 'Aoife Sullivan', 'Aoife Sullavan'], 'exact matches first, then the variant');
  assert.deepEqual(sul.results.map((x) => x.match), ['exact', 'exact', 'phonetic']);
  assert.deepEqual(sul.results[0].matchReasons, ['primary name matches']);
  assert.match(sul.results[2].matchReasons[0], /^sounds like/);

  assert.deepEqual(names(s('Lindqvist')), ['Nils Lindqvist', 'Nils Lindkvist', 'Nils Lindquist']);
  assert.deepEqual(names(s('Lindquist')), ['Nils Lindquist', 'Nils Lindkvist', 'Nils Lindqvist']);
  assert.deepEqual(names(s('Lindkvist')), ['Nils Lindkvist', 'Nils Lindquist', 'Nils Lindqvist']);

  const nowak = s('Nowak');
  assert.deepEqual(names(nowak), ['Jan Nowak', 'Jan Novak', 'Marta Kowalska'], 'Novak is found as a primary and as a married name');
  assert.match(nowak.results[2].matchReasons[0], /^sounds like/);
  assert.deepEqual(names(s('Dombrowski')), ['Stefan Dombrowski', 'Stefan Dąbrowski'], 'ą read as a nasal; plain "Dabrowski" has a different code');
  assert.deepEqual(names(s('Dąbrowski')), ['Stefan Dabrowski', 'Stefan Dąbrowski', 'Stefan Dombrowski'], 'accent-insensitive "Dabrowski" is an exact match too; the nasal reading of ą finds Dombrowski');

  // Every word must match, exactly or by sound.
  assert.deepEqual(names(s('Jan Novak')), ['Jan Novak', 'Jan Nowak']);
  assert.deepEqual(names(s('Yan Novak')), ['Jan Novak', 'Jan Nowak'], 'J and Y share a reading');
  assert.deepEqual(names(s('Ruth Novak')), []);
  assert.deepEqual(names(s('Zzyzx')), []);
  // Birth year still filters and orders.
  assert.deepEqual(names(S.searchPeople(db, { datasetId: 'nv', query: 'Sullavan', phonetic: true, birthYear: 1848, tolerance: 1 })), ['Aoife Sullivan']);
});

test('a leading "~" in the query turns similar spellings on', () => {
  const db = setup();
  assert.deepEqual(names(S.searchPeople(db, { datasetId: 'nv', query: '~Nowak' })), ['Jan Nowak', 'Jan Novak', 'Marta Kowalska']);
  assert.deepEqual(names(S.searchPeople(db, { datasetId: 'nv', query: '~ Sullavan' })), ['Aoife Sullavan', "Aoife O'Sullivan", 'Aoife Sullivan']);
  assert.equal(S.searchPeople(db, { datasetId: 'nv', query: '~' }).total, 14, 'a bare "~" is an empty query');
});

test('codes are stored on first use, rebuilt after re-import, removed with the dataset', () => {
  const db = setup();
  const tables = () => (db.prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'name_codes%' AND type = 'table'`).all() as any[]).length;
  const count = () => Number((db.prepare('SELECT count(*) n FROM name_codes').get() as any).n);
  assert.equal(tables(), 0, 'the base schema is unchanged; an existing database needs no migration');
  S.searchPeople(db, { datasetId: 'nv', query: 'Novak' });
  assert.equal(tables(), 0, 'an ordinary search does not build the index');
  S.searchPeople(db, { datasetId: 'nv', query: 'Novak', phonetic: true });
  assert.equal(tables(), 2);
  const n = count();
  assert.ok(n > 14);
  assert.equal(S.indexNameCodes(db, 'nv'), true);
  assert.equal(count(), n, 'indexing again adds nothing');
  const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT person_id FROM name_codes WHERE dataset_id = 'nv' AND code = '675000'`).all() as any[]).map((r) => r.detail).join(' ');
  assert.match(plan, /SEARCH/, 'lookups use the key, not a scan');

  // Re-import: the cascade clears the old rows and the next search rebuilds them.
  commitImport(db, parseGedcom(variants, 'name-variants.ged', 'nv'), { id: 'nv', name: 'Variants', kind: 'import' });
  assert.equal(count(), 0);
  assert.equal(S.searchPeople(db, { datasetId: 'nv', query: 'Novak', phonetic: true }).total, 3);
  assert.equal(count(), n);
  deleteDataset(db, 'nv');
  assert.equal(count(), 0);
});

test('read-only database: codes are computed in memory and nothing is written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'recordsift-phon-'));
  try {
    const path = join(dir, 'k.db');
    setup(path).close();
    const ro = openDb(path, { readOnly: true });
    assert.equal(S.indexNameCodes(ro, 'nv'), false);
    assert.deepEqual(names(S.searchPeople(ro, { datasetId: 'nv', query: 'Lindquist', phonetic: true })), ['Nils Lindquist', 'Nils Lindkvist', 'Nils Lindqvist']);
    assert.equal((ro.prepare(`SELECT count(*) n FROM sqlite_master WHERE name LIKE 'name_codes%'`).get() as any).n, 0);
    ro.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
