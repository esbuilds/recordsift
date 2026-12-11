import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import * as S from '../src/core/service.ts';

const g7 = () => parseGedcom(readFileSync(new URL('../fixtures/gedcom7.ged', import.meta.url)), 'gedcom7.ged', 'g7');
const person = (d: ReturnType<typeof g7>, x: string) => d.persons.find((p) => p.xref === `@${x}@`)!;

test('GEDCOM 7 header, no CHAR line, counts', () => {
  const d = g7();
  assert.equal(d.summary.gedcomVersion, '7.0');
  assert.equal(d.summary.encoding, 'UTF-8');
  assert.equal(d.summary.stats.people, 3);
  assert.equal(d.summary.stats.families, 1);
});

test('@VOID@ pointers are recorded as explicitly unknown and never warned about', () => {
  const d = g7();
  assert.deepEqual(d.summary.warnings.filter((w) => w.code === 'unresolved_reference'), []);
  assert.equal(d.summary.warningCounts.warning, 0);
  const f = d.families[0];
  assert.deepEqual(f.explicitUnknown, ['WIFE', 'CHIL'], 'FAM with WIFE @VOID@ and CHIL @VOID@');
  assert.deepEqual(f.partners, ['g7:I2'], 'no placeholder person is invented');
  assert.deepEqual(f.children, ['g7:I1']);
  assert.deepEqual(person(d, 'I1').explicitUnknown, ['FAMS']);
  assert.deepEqual(person(d, 'I3').explicitUnknown, ['FAMC']);
  assert.equal(d.parentLinks.filter((l) => l.childId === 'g7:I3').length, 0);
  const cite = person(d, 'I2').events[0].citations[0];
  assert.equal(cite.sourceId, null);
  assert.equal(cite.sourceXref, '@VOID@');
  assert.equal(cite.page, 'Entry 12', 'substructures of a void citation are kept');
  assert.equal(d.summary.supportedFeatures['Explicitly unknown pointers (@VOID@)'], 6);
});

test('@VOID@ roles reach the family service', () => {
  const db = openDb(':memory:');
  commitImport(db, g7(), { id: 'g7', name: 'G7', kind: 'import' });
  assert.deepEqual(S.getFamily(db, 'g7:I2').partnerships[0].explicitUnknown, ['WIFE', 'CHIL']);
  assert.deepEqual(S.getFamily(db, 'g7:I1').parentFamilies[0].explicitUnknown, ['WIFE', 'CHIL']);
  assert.deepEqual(S.getFamily(db, 'g7:I1').partnerships, []);
});

test('PHRASE is kept on dates and pedigrees', () => {
  const d = g7();
  const anna = person(d, 'I1');
  const birth = anna.events.find((e) => e.tag === 'BIRT')!.date!;
  assert.equal(birth.kind, 'exact');
  assert.equal(birth.calendar, 'JULIAN');
  assert.equal(birth.phrase, 'The day before the calendar change in Rome');
  assert.match(birth.note!, /Julian date, converted \(Gregorian 14 Oct 1582\)/);
  const death = anna.events.find((e) => e.tag === 'DEAT')!.date!;
  assert.equal(death.kind, 'unparsed', 'a phrase with no date value is text, not a date');
  assert.equal(death.phrase, 'Easter week, year not given');
  assert.equal(death.lo, null);
  assert.ok(!d.summary.warnings.some((w) => w.code === 'unparsed_date'), 'a phrase-only date is not a parse problem');
  const link = d.parentLinks.find((l) => l.childId === 'g7:I1' && l.parentId === 'g7:I2')!;
  assert.equal(link.pedigree, 'other');
  assert.equal(link.pedigreeRaw, 'OTHER (Raised by her godparents)');
  assert.equal(d.summary.supportedFeatures['Julian calendar dates (converted)'], 2);
});

test('SNOTE pointers resolve to the shared note text', () => {
  const d = g7();
  const text = 'Shared note text, used by more than one record.\nSecond line of the shared note.';
  const anna = person(d, 'I1');
  assert.deepEqual(anna.notes, [text], 'SNOTE @VOID@ adds nothing');
  assert.deepEqual(anna.events[0].notes, [text]);
  assert.deepEqual(d.sources[0].notes, [text]);
  assert.equal(d.summary.unsupportedTags['INDI.SNOTE'], undefined);
});

test('EXID and UID are preserved as extras; other DATE substructures are kept too', () => {
  const d = g7();
  const anna = person(d, 'I1');
  assert.deepEqual(anna.extras.map((e) => [e.path, e.value]), [
    ['INDI.UID', '0a1b2c3d-0000-4000-8000-000000000001'],
    ['INDI.EXID', '9911'],
    ['INDI.EXID.TYPE', 'https://example.invalid/tree'],
  ]);
  assert.equal(d.summary.unsupportedTags['INDI.EXID'], 1);
  assert.equal(d.summary.supportedFeatures['External identifiers (EXID/UID), kept as written'], 2);
  assert.deepEqual(d.families[0].extras.map((e) => [e.path, e.value]), [['FAM.MARR.DATE.TIME', '10:30']]);
});

const parse = (version: string, body: string[]) =>
  parseGedcom(Buffer.from(['0 HEAD', '1 GEDC', `2 VERS ${version}`, ...body, '0 TRLR'].join('\n')), 'at.ged', 'at');

test('GEDCOM 7 "@@" escape: a leading @@ is a literal @, and never a pointer', () => {
  const d = parse('7.0', [
    '0 @I1@ INDI', '1 NAME Test /Person/',
    '1 NOTE @@handle on a message board', '2 CONT @@second line', '2 CONT third @@ line',
    '1 NOTE @@N1@',
    '1 OCCU @@',
    '1 NOTE me@@example.invalid',
    '1 FAMC @@F1@',
    '0 @N1@ SNOTE A shared note that must not be pulled in',
    '0 @F1@ FAM',
  ]);
  const p = d.persons[0];
  assert.equal(p.notes[0], '@handle on a message board\n@second line\nthird @@ line', 'only the leading @@ is an escape in GEDCOM 7; CONT lines are unescaped too');
  assert.equal(p.notes[1], '@N1@', 'an escaped value that looks like a pointer stays text');
  assert.equal(p.events.find((e) => e.tag === 'OCCU')!.value, '@');
  assert.equal(p.notes[2], 'me@@example.invalid', 'GEDCOM 7 does not double an @ inside a value');
  assert.equal(d.parentLinks.length, 0, 'FAMC @@F1@ is text, not a link to F1');
  assert.deepEqual(d.families[0].children, []);
  assert.deepEqual(d.summary.warnings.filter((w) => w.code === 'unresolved_reference'), []);
  assert.match(d.rawRecords.get(p.id)!.text, /1 NOTE @@handle/, 'the original line is kept as written');
});

test('GEDCOM 5.5.1 doubles every @: all of them are undone, date escapes are untouched', () => {
  const d = parse('5.5.1', [
    '1 CHAR UTF-8',
    '0 @I1@ INDI', '1 NAME Test /Person/',
    '1 NOTE Write to me@@example.invalid or @@handle', '2 CONC  and you@@example.invalid',
    '1 NOTE @@N1@@',
    '1 BIRT', '2 DATE @#DJULIAN@ 4 OCT 1582',
    '1 NOTE @N1@',
    '0 @N1@ NOTE Shared note',
  ]);
  const p = d.persons[0];
  assert.equal(p.notes[0], 'Write to me@example.invalid or @handle and you@example.invalid');
  assert.equal(p.notes[1], '@N1@', 'escaped text, not the shared note');
  assert.equal(p.notes[2], 'Shared note', 'a real pointer still resolves');
  assert.equal(p.events[0].date!.calendar, 'JULIAN');
});

test('"@@" before the version is known, or with no header, only loses the leading escape', () => {
  const d = parseGedcom(Buffer.from(['0 @I1@ INDI', '1 NAME Test /Person/', '1 NOTE @@a b@@c', '0 TRLR'].join('\n')), 'nohead.ged', 'nh');
  assert.equal(d.persons[0].notes[0], '@a b@@c');
});

test('a record with no identifier is a note in GEDCOM 7, which allows it, and a warning in 5.5.1', () => {
  const sev = (vers: string) => parseGedcom(Buffer.from(`0 HEAD\n1 GEDC\n2 VERS ${vers}\n0 INDI\n1 NAME A /B/\n0 TRLR\n`), 'x.ged', 'x')
    .summary.warnings.filter((w) => w.code === 'missing_xref').map((w) => w.severity);
  assert.deepEqual(sev('7.0'), ['info']);
  assert.deepEqual(sev('5.5.1'), ['warning']);
});
