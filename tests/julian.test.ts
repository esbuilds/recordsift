import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JULIAN_NOTE, julianToGregorian, parseDate, pointBounds, sortYear } from '../src/core/dates.ts';

test('Julian to Gregorian day conversion at the 1582 and 1752 changeovers', () => {
  // Rome: Thursday 4 Oct 1582 (Julian) was followed by Friday 15 Oct 1582 (Gregorian).
  assert.deepEqual(julianToGregorian(1582, 10, 4), { y: 1582, m: 10, d: 14 });
  assert.deepEqual(julianToGregorian(1582, 10, 5), { y: 1582, m: 10, d: 15 });
  // Britain and its colonies: Wednesday 2 Sep 1752 (Julian) was followed by Thursday 14 Sep 1752 (Gregorian).
  assert.deepEqual(julianToGregorian(1752, 9, 2), { y: 1752, m: 9, d: 13 });
  assert.deepEqual(julianToGregorian(1752, 9, 3), { y: 1752, m: 9, d: 14 });
  // The gap grows by a day at each century year that is a leap year only in the Julian calendar.
  assert.deepEqual(julianToGregorian(1700, 2, 28), { y: 1700, m: 3, d: 10 });
  assert.deepEqual(julianToGregorian(1700, 2, 29), { y: 1700, m: 3, d: 11 });
  assert.deepEqual(julianToGregorian(1700, 3, 1), { y: 1700, m: 3, d: 12 });
  assert.deepEqual(julianToGregorian(1900, 3, 1), { y: 1900, m: 3, d: 14 });
});

test('@#DJULIAN@ dates keep raw and calendar, get Gregorian bounds and a note', () => {
  const d = parseDate('@#DJULIAN@ 4 OCT 1582');
  assert.equal(d.kind, 'exact');
  assert.equal(d.raw, '@#DJULIAN@ 4 OCT 1582');
  assert.equal(d.calendar, 'JULIAN');
  assert.deepEqual(d.start, { y: 1582, m: 10, d: 4 }, 'start is the date as written');
  assert.equal(d.label, '4 Oct 1582 (Julian)');
  assert.ok(d.note!.startsWith(JULIAN_NOTE));
  assert.match(d.note!, /Gregorian 14 Oct 1582/);
  assert.deepEqual([d.lo, d.hi], pointBounds({ y: 1582, m: 10, d: 14 }));
  // It sorts immediately before the first Gregorian day.
  const next = parseDate('15 OCT 1582');
  assert.ok(Math.abs(d.hi! - next.lo!) < 1e-9, 'ends where 15 Oct 1582 begins');
  assert.ok(sortYear(d)! < sortYear(next)!);
});

test('GEDCOM 7 JULIAN keyword, 1752 examples, ordering against Gregorian dates', () => {
  const j = parseDate('JULIAN 2 SEP 1752');
  assert.equal(j.calendar, 'JULIAN');
  assert.deepEqual([j.lo, j.hi], pointBounds({ y: 1752, m: 9, d: 13 }));
  assert.ok(Math.abs(j.hi! - parseDate('14 SEP 1752').lo!) < 1e-9, 'ends where 14 Sep 1752 begins');
  // Written as the same day and month, the Julian date is 11 days later than the Gregorian one in 1752.
  assert.ok(parseDate('JULIAN 10 SEP 1752').lo! > parseDate('20 SEP 1752').lo!);
  assert.ok(parseDate('JULIAN 10 SEP 1752').lo! < parseDate('22 SEP 1752').lo!);
});

test('Julian month and year precision become Gregorian intervals', () => {
  const y = parseDate('@#DJULIAN@ 1700');
  assert.equal(y.lo, pointBounds({ y: 1700, m: 1, d: 11 })[0]);
  assert.equal(y.hi, pointBounds({ y: 1701, m: 1, d: 11 })[1]);
  assert.match(y.note!, /Gregorian 11 Jan 1700 to 11 Jan 1701/);
  const m = parseDate('@#DJULIAN@ FEB 1700');
  assert.equal(m.lo, pointBounds({ y: 1700, m: 2, d: 11 })[0]);
  assert.equal(m.hi, pointBounds({ y: 1700, m: 3, d: 11 })[1], 'Julian February 1700 has 29 days');
  assert.equal(parseDate('@#DJULIAN@ 29 FEB 1700').kind, 'exact', '1700 is a leap year in the Julian calendar');
  assert.equal(parseDate('29 FEB 1700').kind, 'unparsed', 'but not in the Gregorian calendar');
  assert.equal(parseDate('@#DJULIAN@ 30 FEB 1700').kind, 'unparsed');
});

test('Julian with qualifiers, ranges and dual years', () => {
  const abt = parseDate('ABT @#DJULIAN@ 1650');
  assert.equal(abt.kind, 'approximate');
  assert.equal(abt.calendar, 'JULIAN');
  assert.equal(abt.label, 'about 1650 (Julian)');
  const bef = parseDate('BEF JULIAN 1 MAR 1600');
  assert.equal(bef.kind, 'before');
  assert.equal(bef.hi, pointBounds({ y: 1600, m: 3, d: 11 })[0]);
  const r = parseDate('BET @#DJULIAN@ 1 JAN 1700 AND @#DJULIAN@ 5 JAN 1700');
  assert.equal(r.kind, 'range');
  assert.equal(r.lo, pointBounds({ y: 1700, m: 1, d: 11 })[0]);
  assert.equal(r.hi, pointBounds({ y: 1700, m: 1, d: 15 })[1]);
  // George Washington: 11 Feb 1731/32 Old Style is 22 Feb 1732.
  const dual = parseDate('@#DJULIAN@ 11 FEB 1731/32');
  assert.match(dual.note!, /dual year 1731\/32 computed as 1732/);
  assert.match(dual.note!, /Gregorian 22 Feb 1732/);
  // Dual dating without a calendar escape is unchanged: no conversion, no Julian note.
  const plain = parseDate('11 FEB 1750/51');
  assert.equal(plain.calendar, undefined);
  assert.deepEqual([plain.lo, plain.hi], pointBounds({ y: 1751, m: 2, d: 11 }));
  assert.ok(!plain.note!.includes('Julian'));
});

test('unknown calendars and B.C. dates are kept as written, not converted', () => {
  for (const raw of ['@#DROMAN@ 5', '@#DUNKNOWN@ 1 JAN 1800']) {
    const d = parseDate(raw);
    assert.equal(d.kind, 'unparsed', raw);
    assert.equal(d.raw, raw);
    assert.match(d.note!, /preserved but not converted/);
  }
  assert.equal(parseDate('@#DHEBREW@ 1 TSH 5600').kind, 'exact', 'Hebrew dates are converted, see calendars.test.ts');
  assert.equal(parseDate('@#DJULIAN@ 44 B.C.').kind, 'unparsed');
  assert.equal(parseDate('@#DGREGORIAN@ 15 OCT 1582').calendar, 'GREGORIAN');
  assert.equal(parseDate('FROM').kind, 'unparsed', 'a keyword with no date does not throw');
});
