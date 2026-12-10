import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeAnsel } from '../src/core/ansel.ts';
import { decode, parseGedcom } from '../src/core/gedcom.ts';

const bytes = (...parts: (string | number)[]) => Buffer.concat(parts.map((p) => (typeof p === 'number' ? Buffer.from([p]) : Buffer.from(p, 'latin1'))));
const ansel = (...parts: (string | number)[]) => decodeAnsel(bytes(...parts));

test('ANSEL combining diacritics precede the base letter and come out as NFC', () => {
  assert.deepEqual(ansel('Zo', 0xe8, 'e'), { text: 'Zoë', undecodable: 0 });
  assert.equal(ansel('M', 0xe8, 'uller').text, 'Müller');
  assert.equal(ansel('caf', 0xe2, 'e').text, 'café');
  assert.equal(ansel('Fran', 0xf0, 'cois').text, 'François');
  assert.equal(ansel('Dvo', 0xe9, 'r', 0xe2, 'ak').text, 'Dvořák');
  assert.equal(ansel(0xea, 'Angstr', 0xe8, 'om').text, 'Ångström');
  assert.equal(ansel('Pe', 0xe4, 'na').text, 'Peña');
  assert.equal(ansel('W', 0xe2, 'ojcik, ', 0xf1, 'a').text, 'Wójcik, ą');
  const zoe = ansel('Zo', 0xe8, 'e').text;
  assert.equal(zoe.length, 3, 'precomposed, not letter + combining mark');
  assert.equal(zoe, zoe.normalize('NFC'));
});

test('ANSEL spacing characters', () => {
  assert.equal(ansel('S', 0xb2, 'ren').text, 'Søren');
  assert.equal(ansel(0xa1, 'ucja').text, 'Łucja');
  assert.equal(ansel('Wa', 0xb1, 0xf1, 'esa').text, 'Wałęsa');
  assert.equal(ansel(0xa2, 0xa3, 0xa4, 0xa5, 0xa6).text, 'ØĐÞÆŒ');
  assert.equal(ansel(0xb3, 0xb4, 0xb5, 0xb6, 0xb8, 0xba).text, 'đþæœıð');
  assert.equal(ansel(0xac, 0xad, 0xbc, 0xbd).text, 'ƠƯơư');
  assert.equal(ansel(0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xae, 0xb0, 0xb7, 0xb9).text, 'ʹ·♭®±ʼʻʺ£');
  assert.equal(ansel(0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8).text, '°ℓ℗©♯¿¡ß€');
  assert.equal(ansel('Stra', 0xcf, 'e').text, 'Straße', 'GEDCOM 5.5.1 position for eszett');
});

test('ANSEL: several diacritics on one letter, and the two-letter ligature', () => {
  // Vietnamese ệ: dot below + circumflex on e. Both orders give the same NFC letter.
  assert.equal(ansel('Vi', 0xf2, 0xe3, 'et').text, 'Việt');
  assert.equal(ansel('Vi', 0xe3, 0xf2, 'et').text, 'Việt');
  // ligature halves: first half before the first letter, second half before the second
  assert.equal(ansel(0xeb, 't', 0xec, 's').text, 't͡s');
});

test('ANSEL: bytes without a verified meaning become U+FFFD and are counted', () => {
  const r = ansel('a', 0xbe, 'b', 0xfc, 'c', 0x81);
  assert.equal(r.text, 'a�b�c�');
  assert.equal(r.undecodable, 3);
  const dangling = ansel('abc', 0xe2, '\n');
  assert.equal(dangling.text, 'abc�\n', 'a diacritic at the end of a line has no letter to attach to');
  assert.equal(dangling.undecodable, 1);
  assert.equal(ansel('plain ASCII only').undecodable, 0);
});

test('GEDCOM declared as ANSEL is decoded; the warning is only for undecodable bytes', () => {
  const head = '0 HEAD\n1 CHAR ANSEL\n0 @I1@ INDI\n1 NAME ';
  const clean = parseGedcom(bytes(head, 'Zo', 0xe8, 'e /M', 0xe8, 'uller/\n1 BIRT\n2 PLAC K', 0xb2, 'benhavn\n0 @I2@ INDI\n1 NAME ', 0xa1, 'ucja /Caf', 0xe2, 'e/\n0 TRLR\n'), 'ansel.ged');
  assert.equal(clean.summary.encoding, 'ANSEL');
  assert.deepEqual(clean.persons.map((p) => p.names[0].full), ['Zoë Müller', 'Łucja Café']);
  assert.equal(clean.places[0].raw, 'København');
  assert.ok(!clean.summary.warnings.some((w) => w.code === 'ansel_not_decoded'));

  const partial = decode(bytes(head, 'Zo', 0xe8, 'e ', 0xbf, '\n'));
  const w = partial.warnings.find((x) => x.code === 'ansel_not_decoded');
  assert.match(w!.message, /^File declares ANSEL\. 1 byte had no known ANSEL meaning/);
  assert.ok(partial.text.includes('Zoë �'));
});
