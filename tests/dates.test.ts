import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDate, looseBounds } from '../src/core/dates.ts';

test('exact dates at day, month and year precision', () => {
  const d = parseDate('12 MAR 1848');
  assert.equal(d.kind, 'exact');
  assert.deepEqual(d.start, { y: 1848, m: 3, d: 12 });
  assert.equal(d.label, '12 Mar 1848');
  assert.ok(d.hi! - d.lo! < 0.01, 'a day is narrow');
  const m = parseDate('MAR 1848');
  assert.deepEqual(m.start, { y: 1848, m: 3 });
  const y = parseDate('1848');
  assert.equal(y.lo, 1848);
  assert.equal(y.hi, 1849, 'year precision spans the whole year, not a point');
});

test('approximate, before, after', () => {
  for (const [raw, q] of [['ABT 1880', 'ABT'], ['CAL 1880', 'CAL'], ['EST 1880', 'EST']]) {
    const d = parseDate(raw);
    assert.equal(d.kind, 'approximate');
    assert.equal(d.qualifier, q);
  }
  const b = parseDate('BEF 1880');
  assert.equal(b.kind, 'before');
  assert.equal(b.lo, null);
  assert.equal(b.hi, 1880);
  const a = parseDate('AFT 1965');
  assert.equal(a.kind, 'after');
  assert.equal(a.lo, 1966);
  assert.equal(a.hi, null);
});

test('ranges and periods are intervals', () => {
  const r = parseDate('BET 1904 AND 1906');
  assert.equal(r.kind, 'range');
  assert.equal(r.lo, 1904);
  assert.equal(r.hi, 1907);
  assert.equal(r.label, 'between 1904 and 1906');
  const p = parseDate('FROM 1899 TO 1925');
  assert.equal(p.kind, 'period');
  assert.equal(p.label, 'from 1899 to 1925');
  assert.equal(parseDate('FROM 1900').hi, null);
  assert.equal(parseDate('TO 1900').lo, null);
  assert.equal(parseDate('BET 1910 AND 1900').kind, 'unparsed', 'reversed range is not silently fixed');
});

test('unknown and unparsed keep the raw text', () => {
  assert.equal(parseDate('').kind, 'unknown');
  assert.equal(parseDate(undefined).kind, 'unknown');
  const ph = parseDate('(lost at sea, winter of 1942)');
  assert.equal(ph.kind, 'unparsed');
  assert.equal(ph.phrase, 'lost at sea, winter of 1942');
  assert.equal(ph.raw, '(lost at sea, winter of 1942)');
  assert.equal(parseDate('31 FEB 1900').kind, 'unparsed');
  assert.equal(parseDate('sometime in spring').kind, 'unparsed');
  assert.equal(parseDate('1880 B.C.').kind, 'unparsed');
});

test('INT keeps phrase and value; dual years and lenient keywords are noted', () => {
  const i = parseDate('INT 1760 (the hard winter)');
  assert.equal(i.qualifier, 'INT');
  assert.equal(i.phrase, 'the hard winter');
  assert.equal(i.start?.y, 1760);
  const dual = parseDate('11 FEB 1750/51');
  assert.equal(dual.start?.y, 1751);
  assert.match(dual.note ?? '', /dual year/);
  const abt = parseDate('Abt. 1880');
  assert.equal(abt.kind, 'approximate');
  const about = parseDate('about 1880');
  assert.equal(about.kind, 'approximate');
  assert.match(about.note ?? '', /interpreted as ABT/);
  assert.deepEqual(parseDate('12 March 1848').start, { y: 1848, m: 3, d: 12 });
});

test('loose bounds widen approximate dates only', () => {
  assert.deepEqual(looseBounds(parseDate('ABT 1880')), [1870, 1891]);
  assert.deepEqual(looseBounds(parseDate('1880')), [1880, 1881]);
  assert.deepEqual(looseBounds(null), [null, null]);
});

test('audit fixes: century-crossing dual years, INT is uncertain, reversed ranges, odd years', () => {
  const dual = parseDate('11 FEB 1699/00');
  assert.equal(dual.start?.y, 1700);
  assert.equal(parseDate('11 FEB 1750/51').start?.y, 1751);
  assert.equal(parseDate('INT 4 JUL 1730 (family guess)').kind, 'approximate');
  assert.equal(parseDate('BET 1 JAN 1900 AND 1899').kind, 'unparsed');
  assert.equal(parseDate('BET 1900 AND 1900').kind, 'range');
  assert.equal(parseDate('0000').kind, 'unparsed');
  assert.match(parseDate('3 JUN 81').note ?? '', /two-digit/);
});

test('real-world export shapes are read, and each reading is noted', () => {
  const es = parseDate('14 Ago 1890');
  assert.deepEqual([es.kind, es.start], ['exact', { y: 1890, m: 8, d: 14 }]);
  assert.match(es.note ?? '', /month "ago" read as Aug/);
  assert.deepEqual(parseDate('3 abril 1902').start, { y: 1902, m: 4, d: 3 });
  assert.deepEqual(parseDate('9 Dic 1950').start, { y: 1950, m: 12, d: 9 });
  assert.deepEqual(parseDate('2 août 1914').start, { y: 1914, m: 8, d: 2 });
  assert.deepEqual(parseDate('5 März 1920').start, { y: 1920, m: 3, d: 5 });
  assert.deepEqual(parseDate('ABT Sept 1900').start, { y: 1900, m: 9 });
  const mdy = parseDate('Feb 14 1902');
  assert.deepEqual(mdy.start, { y: 1902, m: 2, d: 14 });
  assert.match(mdy.note ?? '', /month-day-year/);
  const glued = parseDate('14Feb1902');
  assert.deepEqual(glued.start, { y: 1902, m: 2, d: 14 });
  assert.match(glued.note ?? '', /missing spaces/);
  const range = parseDate('1890 - 1895');
  assert.deepEqual([range.kind, range.lo, range.hi], ['range', 1890, 1896]);
  assert.match(range.note ?? '', /hyphenated/);
  const unk = parseDate('Unknown');
  assert.equal(unk.kind, 'unknown');
  assert.equal(unk.note, 'stated as unknown in the file');
  // GEDCOM forms are unchanged and carry no extra notes
  assert.equal(parseDate('12 MAR 1848').note, undefined);
  assert.equal(parseDate('@#DJULIAN@ 4 OCT 1582').kind, 'exact');
  assert.equal(parseDate('1880-03-12').start?.d, 12);
  assert.equal(parseDate('14 Xyz 1890').kind, 'unparsed');
});
