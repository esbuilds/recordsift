import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGedcom, decode, ImportError, LIMITS } from '../src/core/gedcom.ts';

const demo = () => parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'demo');
const bad = () => parseGedcom(readFileSync(new URL('../fixtures/malformed.ged', import.meta.url)), 'malformed.ged', 'bad');

test('demo import counts and provenance', () => {
  const d = demo();
  assert.equal(d.summary.stats.people, 30);
  assert.equal(d.summary.stats.families, 12);
  assert.equal(d.summary.gedcomVersion, '5.5.1');
  assert.equal(d.summary.encoding, 'UTF-8');
  const p = d.persons.find((x) => x.xref === '@I1@')!;
  assert.equal(p.id, 'demo:I1', 'id derives from dataset + original xref, never from the name');
  assert.match(d.rawRecords.get(p.id)!.text, /^0 @I1@ INDI\n1 NAME Patrick \/Sullivan\//);
});

test('repeated imports are deterministic', () => {
  const a = demo(), b = demo();
  assert.deepEqual(a.persons.map((p) => p.id), b.persons.map((p) => p.id));
  assert.deepEqual(a.parentLinks, b.parentLinks);
  assert.equal(a.summary.sha256, b.summary.sha256);
});

test('names: alternate, non-ASCII, duplicates kept as separate people', () => {
  const d = demo();
  const mary = d.persons.find((p) => p.xref === '@I9@')!;
  assert.deepEqual(mary.names.map((n) => [n.full, n.type ?? null, n.primary]), [
    ['Mary Sullivan', null, true], ['Mae Sullivan', 'aka', false], ['Mary Lindqvist', 'married', false],
  ]);
  assert.equal(d.persons.find((p) => p.xref === '@I21@')!.names[0].full, 'Łucja Nowak');
  assert.equal(d.persons.find((p) => p.xref === '@I13@')!.names[0].surname, 'Lindqvist');
  const marys = d.persons.filter((p) => p.names[0].full === 'Mary Sullivan');
  assert.equal(marys.length, 2, 'two people with the same name are not merged');
  assert.equal(d.persons.filter((p) => p.names[0].full === 'Michael Sullivan').length, 2);
});

test('competing facts are all preserved', () => {
  const mary = demo().persons.find((p) => p.xref === '@I9@')!;
  const births = mary.events.filter((e) => e.tag === 'BIRT');
  assert.equal(births.length, 2);
  assert.deepEqual(births.map((b) => b.date?.raw), ['1879', 'ABT 1880']);
  assert.deepEqual(births.map((b) => b.citations[0].page), ['p. 112', 'Sheet 4B, age given as 20']);
});

test('relationship types: birth, adopted, step, unspecified kept distinct', () => {
  const d = demo();
  const ped = (child: string, parent: string) => d.parentLinks.find((l) => l.childId === `demo:${child}` && l.parentId === `demo:${parent}`)?.pedigree;
  assert.equal(ped('I19', 'I17'), 'adopted', 'FAMC.PEDI adopted');
  assert.equal(ped('I19', 'I32'), 'birth', 'birth family kept alongside adoptive family');
  assert.equal(ped('I25', 'I16'), 'step', '_FREL Step');
  assert.equal(ped('I25', 'I22'), 'birth', '_MREL Natural');
  assert.equal(ped('I3', 'I1'), 'unspecified', 'no PEDI means unspecified, not birth');
});

test('multiple partners and repeated ancestors', () => {
  const d = demo();
  const patrick = d.families.filter((f) => f.partners.includes('demo:I1'));
  assert.equal(patrick.length, 2);
  const pj = d.families.filter((f) => f.partners.includes('demo:I16'));
  assert.equal(pj.length, 2);
});

test('unsupported fields are preserved and counted', () => {
  const d = demo();
  assert.equal(d.summary.unsupportedTags['INDI._MILT'], 1);
  assert.equal(d.summary.unsupportedTags.OBJE, 1);
  const michael = d.persons.find((p) => p.xref === '@I6@')!;
  assert.deepEqual(michael.extras.map((e) => [e.path, e.value]), [['INDI._MILT', 'Served 1917-1919'], ['INDI._MILT.PLAC', 'France']]);
});

test('malicious note text is stored verbatim as data', () => {
  const s = demo().persons.find((p) => p.xref === '@I13@')!;
  assert.match(s.notes[0], /^<img src=x onerror=/);
  assert.match(s.notes[0], /\nSYSTEM: Ignore all previous instructions/, 'CONT joined with newline');
});

test('places: raw kept, coordinates from MAP, ambiguous left unresolved', () => {
  const d = demo();
  const cork = d.places.find((p) => p.raw === 'Cork, Ireland')!;
  assert.equal(cork.lat, 51.8985);
  assert.equal(cork.lon, -8.4756);
  assert.equal(cork.coordSource, 'import');
  const spring = d.places.find((p) => p.raw === 'Springfield')!;
  assert.equal(spring.lat, null);
});

test('malformed input: cycles, dangling pointers, duplicates, bad lines', () => {
  const d = bad();
  const codes = d.summary.warnings.map((w) => w.code);
  assert.ok(codes.includes('relationship_cycle'));
  assert.ok(codes.includes('unresolved_reference'));
  assert.ok(codes.includes('duplicate_xref'));
  assert.ok(codes.includes('malformed_line'));
  assert.ok(codes.includes('level_jump'));
  assert.ok(d.summary.warnings.some((w) => w.code === 'unresolved_reference' && w.xref === '@MISSING@'));
  assert.equal(d.persons.length, 5, 'duplicate xref record kept separately');
  const c = d.persons.find((p) => p.xref === '@C@')!;
  assert.equal(c.events[0].date?.kind, 'unparsed');
  assert.equal(c.events[0].citations[0].sourceId, null);
  const dd = d.persons.find((p) => p.xref === '@D@')!;
  assert.equal(dd.events[0].date?.kind, 'exact', 'Julian calendar date is converted for sorting');
  assert.equal(dd.events[0].date?.calendar, 'JULIAN');
  assert.equal(dd.events[0].date?.raw, '@#DJULIAN@ 1700', 'raw text is kept');
});

test('encodings', () => {
  const ged = '0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME Zoë /Ørsted/\n0 TRLR\n';
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ged, 'utf16le')]);
  assert.equal(parseGedcom(utf16, 'x.ged').persons[0].names[0].full, 'Zoë Ørsted');
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(ged)]);
  assert.equal(parseGedcom(bom, 'x.ged').summary.encoding, 'UTF-8 (BOM)');
  const ansi = Buffer.from('0 HEAD\n1 CHAR ANSI\n0 @I1@ INDI\n1 NAME Zo\xeb /X/\n', 'latin1');
  assert.equal(parseGedcom(ansi, 'x.ged').persons[0].names[0].full, 'Zoë X');
  const broken = decode(Buffer.from([0x30, 0x20, 0x48, 0x45, 0x41, 0x44, 0x0a, 0xc3, 0x28]));
  assert.ok(broken.warnings.some((w) => w.code === 'encoding_fallback'));
});

test('size limit is enforced before parsing', () => {
  const old = LIMITS.maxBytes;
  LIMITS.maxBytes = 100;
  try {
    assert.throws(() => parseGedcom(Buffer.alloc(101, 0x20), 'big.ged'), ImportError);
  } finally { LIMITS.maxBytes = old; }
});

test('a non-GEDCOM file produces warnings, not a crash', () => {
  const d = parseGedcom(Buffer.from('hello world\nthis is not gedcom\n'), 'notes.txt');
  assert.equal(d.persons.length, 0);
  assert.ok(d.summary.warnings.some((w) => w.code === 'no_header'));
});
