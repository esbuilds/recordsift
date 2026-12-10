import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frenchToGregorian, hebrewToGregorian, parseDate, pointBounds, sortYear } from '../src/core/dates.ts';
import { parseGedcom } from '../src/core/gedcom.ts';

const g = (y: number, m: number, d: number) => ({ y, m, d });

test('Hebrew to Gregorian: known new years and festivals', () => {
  // Rosh Hashanah (1 Tishrei)
  assert.deepEqual(hebrewToGregorian(5785, 'TSH', 1), g(2024, 10, 3));
  assert.deepEqual(hebrewToGregorian(5761, 'TSH', 1), g(2000, 9, 30));
  assert.deepEqual(hebrewToGregorian(5709, 'TSH', 1), g(1948, 10, 4));
  // The day before a new year is 29 Elul of the year before.
  assert.deepEqual(hebrewToGregorian(5784, 'ELL', 29), g(2024, 10, 2));
  // Yom Kippur 5734, first day of Passover 5784, first day of Hanukkah 5784
  assert.deepEqual(hebrewToGregorian(5734, 'TSH', 10), g(1973, 10, 6));
  assert.deepEqual(hebrewToGregorian(5784, 'NSN', 15), g(2024, 4, 23));
  assert.deepEqual(hebrewToGregorian(5784, 'KSL', 25), g(2023, 12, 8));
  // 5 Iyar 5708 was 14 May 1948.
  assert.deepEqual(hebrewToGregorian(5708, 'IYR', 5), g(1948, 5, 14));
});

test('Hebrew leap years: Adar, Adar I and Adar II', () => {
  // Purim is 14 Adar, in Adar II when the year has two. 5783 has one Adar, 5784 has two.
  assert.deepEqual(hebrewToGregorian(5783, 'ADR', 14), g(2023, 3, 7));
  assert.deepEqual(hebrewToGregorian(5784, 'ADS', 14), g(2024, 3, 24));
  assert.deepEqual(hebrewToGregorian(5784, 'ADR', 14), g(2024, 2, 23), 'Adar I is 30 days earlier');
  assert.equal(hebrewToGregorian(5783, 'ADS', 14), null);

  const adarI = parseDate('@#DHEBREW@ 14 ADR 5784');
  assert.equal(adarI.label, '14 Adar I 5784 (Hebrew)');
  assert.match(adarI.note!, /leap year; ADR read as Adar I/);
  assert.equal(parseDate('@#DHEBREW@ 14 ADR 5783').label, '14 Adar 5783 (Hebrew)');
  assert.ok(!parseDate('@#DHEBREW@ 14 ADR 5783').note!.includes('leap'));

  // Adar II in a year with one Adar is ambiguous (which Adar, or which year?). It is kept, not guessed.
  const bad = parseDate('@#DHEBREW@ 14 ADS 5783');
  assert.equal(bad.kind, 'unparsed');
  assert.equal(bad.raw, '@#DHEBREW@ 14 ADS 5783');
  assert.equal(bad.calendar, 'HEBREW');
  assert.deepEqual([bad.lo, bad.hi], [null, null]);
  assert.match(bad.note!, /Adar II\) does not exist in 5783/);
});

test('Hebrew month lengths vary with the year', () => {
  // 5785 has 355 days: Cheshvan has 30 days. 5784 has 383: Cheshvan 29 and Kislev 29.
  assert.deepEqual(hebrewToGregorian(5785, 'CSH', 30), g(2024, 12, 1));
  assert.equal(parseDate('@#DHEBREW@ 30 CSH 5784').kind, 'unparsed');
  assert.equal(parseDate('@#DHEBREW@ 30 KSL 5784').kind, 'unparsed');
  assert.equal(parseDate('@#DHEBREW@ 30 KSL 5785').kind, 'exact');
  assert.equal(parseDate('@#DHEBREW@ 30 TVT 5785').kind, 'unparsed', 'Tevet always has 29 days');
});

test('@#DHEBREW@ keeps raw and calendar, labels as written, bounds are Gregorian', () => {
  const d = parseDate('@#DHEBREW@ 1 TSH 5785');
  assert.equal(d.kind, 'exact');
  assert.equal(d.raw, '@#DHEBREW@ 1 TSH 5785');
  assert.equal(d.calendar, 'HEBREW');
  assert.equal(d.label, '1 Tishrei 5785 (Hebrew)');
  assert.match(d.note!, /^Hebrew date, converted \(Gregorian 3 Oct 2024; the Hebrew day begins at sunset the evening before\)/);
  assert.deepEqual([d.lo, d.hi], pointBounds(g(2024, 10, 3)));
  assert.deepEqual(d.start, g(2024, 10, 3), 'start is Gregorian so year displays are not off by 3,760 years');
  assert.ok(sortYear(parseDate('2 OCT 2024'))! < sortYear(d)! && sortYear(d)! < sortYear(parseDate('4 OCT 2024'))!);

  // GEDCOM 7 keyword, month precision: the Gregorian interval the month covers
  const m = parseDate('HEBREW TSH 5785');
  assert.equal(m.label, 'Tishrei 5785 (Hebrew)');
  assert.deepEqual([m.lo, m.hi], [pointBounds(g(2024, 10, 3))[0], pointBounds(g(2024, 11, 1))[1]]);
  assert.match(m.note!, /Gregorian 3 Oct 2024 to 1 Nov 2024/);
  assert.deepEqual(m.start, { y: 2024, m: 10 });

  // Year precision: a Hebrew year straddles two Gregorian years and is never shown as one day.
  const y = parseDate('@#DHEBREW@ 5785');
  assert.equal(y.label, '5785 (Hebrew)');
  assert.deepEqual([y.lo, y.hi], [pointBounds(g(2024, 10, 3))[0], pointBounds(g(2025, 9, 22))[1]]);
  assert.deepEqual(y.start, { y: 2024 });
});

test('Hebrew dates with qualifiers and ranges', () => {
  const abt = parseDate('ABT @#DHEBREW@ 5600');
  assert.equal(abt.kind, 'approximate');
  assert.equal(abt.label, 'about 5600 (Hebrew)');
  assert.equal(abt.calendar, 'HEBREW');
  const bef = parseDate('BEF @#DHEBREW@ 1 TSH 5785');
  assert.deepEqual([bef.lo, bef.hi], [null, pointBounds(g(2024, 10, 3))[0]]);
  const bet = parseDate('BET @#DHEBREW@ 5600 AND @#DHEBREW@ 5601');
  assert.equal(bet.kind, 'range');
  assert.deepEqual(bet.start, { y: 1839 });
  assert.deepEqual(bet.end, { y: 1841 }, 'the end point is the last Gregorian year the range reaches');
  const mixed = parseDate('FROM @#DHEBREW@ 1 TSH 5785 TO 31 DEC 2024');
  assert.equal(mixed.kind, 'period');
  assert.deepEqual([mixed.lo, mixed.hi], [pointBounds(g(2024, 10, 3))[0], pointBounds(g(2024, 12, 31))[1]]);
  assert.equal(parseDate('@#DHEBREW@ 1 XYZ 5785').kind, 'unparsed');
  assert.equal(parseDate('@#DHEBREW@ 1 JAN 5785').kind, 'unparsed', 'Gregorian month names are not Hebrew months');
  assert.equal(parseDate('@#DHEBREW@ 0 TSH 5785').kind, 'unparsed');
  assert.match(parseDate('@#DHEBREW@ 1 TSH 3000').note!, /before 1 CE/);
});

test('French Republican to Gregorian: known dates', () => {
  assert.deepEqual(frenchToGregorian(1, 'VEND', 1), g(1792, 9, 22), 'first day of the calendar');
  assert.deepEqual(frenchToGregorian(2, 'THER', 9), g(1794, 7, 27), '9 Thermidor an II');
  assert.deepEqual(frenchToGregorian(4, 'VEND', 13), g(1795, 10, 5), '13 Vendémiaire an IV');
  assert.deepEqual(frenchToGregorian(5, 'FRUC', 18), g(1797, 9, 4), '18 Fructidor an V');
  assert.deepEqual(frenchToGregorian(8, 'BRUM', 18), g(1799, 11, 9), '18 Brumaire an VIII');
  assert.deepEqual(frenchToGregorian(13, 'FRIM', 11), g(1804, 12, 2), '11 Frimaire an XIII');
  assert.deepEqual(frenchToGregorian(14, 'NIVO', 10), g(1805, 12, 31), 'last day the calendar was in force');
  // New year dates follow from leap years 3, 7 and 11 (and from 1800 not being a Gregorian leap year).
  const newYears = [22, 22, 22, 23, 22, 22, 22, 23, 23, 23, 23, 24, 23, 23];
  newYears.forEach((d, i) => assert.deepEqual(frenchToGregorian(i + 1, 'VEND', 1), g(1792 + i, 9, d), `1 Vendémiaire year ${i + 1}`));
  // Complementary days: five, six in a leap year.
  assert.deepEqual(frenchToGregorian(3, 'COMP', 6), g(1795, 9, 22));
  assert.equal(frenchToGregorian(4, 'COMP', 6), null);
  assert.deepEqual(frenchToGregorian(4, 'COMP', 5), g(1796, 9, 21));
  assert.equal(frenchToGregorian(1, 'VEND', 31), null, 'every month has 30 days');
});

test('@#DFRENCH R@ and FRENCH_R: label, note, bounds, limits', () => {
  for (const raw of ['@#DFRENCH R@ 18 BRUM 8', 'FRENCH_R 18 BRUM 8']) {
    const d = parseDate(raw);
    assert.equal(d.kind, 'exact', raw);
    assert.equal(d.raw, raw);
    assert.equal(d.calendar, 'FRENCH_R');
    assert.equal(d.label, '18 Brumaire year 8 (French Republican)');
    assert.equal(d.note, 'French Republican date, converted (Gregorian 9 Nov 1799)');
    assert.deepEqual([d.lo, d.hi], pointBounds(g(1799, 11, 9)));
  }
  const month = parseDate('@#DFRENCH R@ VEND 1');
  assert.deepEqual([month.lo, month.hi], [pointBounds(g(1792, 9, 22))[0], pointBounds(g(1792, 10, 21))[1]]);
  const year = parseDate('ABT @#DFRENCH R@ 3');
  assert.equal(year.kind, 'approximate');
  assert.deepEqual([year.lo, year.hi], [pointBounds(g(1794, 9, 22))[0], pointBounds(g(1795, 9, 22))[1]], 'year 3 has 366 days');
  assert.match(year.note!, /Gregorian 22 Sep 1794 to 22 Sep 1795/);

  // Years the calendar was not in force are not projected.
  for (const raw of ['@#DFRENCH R@ 1 VEND 15', '@#DFRENCH R@ 1 VEND 79', '@#DFRENCH R@ 1 VEND 0']) {
    const d = parseDate(raw);
    assert.equal(d.kind, 'unparsed', raw);
    assert.equal(d.calendar, 'FRENCH_R');
    assert.match(d.note!, /not converted/);
  }
  assert.equal(parseDate('@#DFRENCH R@ 1 JAN 3').kind, 'unparsed');
});

test('import: converted calendars are counted as features, ambiguous ones are reported', () => {
  const ged = ['0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8',
    '0 @I1@ INDI', '1 NAME Test /Person/', '1 BIRT', '2 DATE @#DHEBREW@ 1 TSH 5600', '1 DEAT', '2 DATE @#DHEBREW@ 3 ADS 5661',
    '0 @I2@ INDI', '1 NAME Other /Person/', '1 BIRT', '2 DATE @#DFRENCH R@ 18 BRUM 8', '0 TRLR'].join('\n');
  const d = parseGedcom(Buffer.from(ged), 'cal.ged', 'cal');
  assert.equal(d.summary.supportedFeatures['Hebrew calendar dates (converted)'], 1);
  assert.equal(d.summary.supportedFeatures['French Republican calendar dates (converted)'], 1);
  const birth = d.persons[0].events[0].date!;
  assert.deepEqual(hebrewToGregorian(5600, 'TSH', 1), birth.start);
  assert.equal(birth.start!.y, 1839);
  const w = d.summary.warnings.filter((x) => x.code === 'unparsed_date');
  assert.equal(w.length, 1);
  assert.match(w[0].message, /Adar II\) does not exist in 5661/);
  assert.equal(d.persons[1].events[0].date!.start!.y, 1799);
});
