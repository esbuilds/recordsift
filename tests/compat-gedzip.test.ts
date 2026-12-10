// Zip import: every archive here is generated in the test from synthetic data. No real export is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zip } from '../scripts/build-zip.ts';
import { extractGedcom, GedzipError, isZip, listZip, crc32 } from '../src/core/gedzip.ts';
import { gedcomFileAdapter } from '../src/core/adapter.ts';
import { ImportError } from '../src/core/gedcom.ts';

const enc = new TextEncoder();
const GED = enc.encode(['0 HEAD', '1 SOUR TEST', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8', '0 @I1@ INDI', '1 NAME Ada /Testperson/', '1 BIRT', '2 DATE 1 JAN 1850', '1 OBJE', '2 FILE media/ada.jpg', '0 @I2@ INDI', '1 NAME Bo /Testperson/', '0 TRLR', ''].join('\n'));
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => e instanceof GedzipError && re.test(e.message));

test('crc32 matches the published check value', () => {
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
});

test('zip is detected by magic bytes, not by name', () => {
  assert.equal(isZip(zip([{ name: 'a.ged', data: GED }])), true);
  assert.equal(isZip(zip([])), true, 'empty archive');
  assert.equal(isZip(GED), false);
  assert.equal(isZip(enc.encode('PK')), false);
});

test('Ancestry-style zip: the single .ged is read, media is counted and not extracted', async () => {
  const z = zip([
    { name: 'Testperson Family Tree/media/ada.jpg', data: JPG, store: true },
    { name: 'Testperson Family Tree/media/census.pdf', data: JPG },
    { name: 'Testperson Family Tree/media/portrait.JPG', data: JPG },
    { name: 'Testperson Family Tree/Testperson Family Tree.ged', data: GED },
    { name: 'Testperson Family Tree/readme.txt', data: enc.encode('hello') },
    { name: '__MACOSX/Testperson Family Tree/._Testperson Family Tree.ged', data: enc.encode('resource fork') },
    { name: 'Testperson Family Tree/', data: new Uint8Array(), store: true },
  ]);
  const r = await extractGedcom(z);
  assert.deepEqual([...r.bytes], [...GED]);
  assert.equal(r.entryName, 'Testperson Family Tree.ged');
  assert.equal(r.layout, 'single-gedcom');
  assert.deepEqual(r.others, { files: 4, media: 3, mediaExtensions: { jpg: 2, pdf: 1 }, other: 1, unsafeNames: 0 });
});

test('GEDZIP: gedcom.ged at the root wins over other .ged files', async () => {
  const other = enc.encode('0 HEAD\n0 @I9@ INDI\n1 NAME Wrong /File/\n0 TRLR\n');
  const r = await extractGedcom(zip([{ name: 'backup/old.ged', data: other }, { name: 'gedcom.ged', data: GED, store: true }, { name: 'photo.png', data: JPG }]));
  assert.equal(r.layout, 'gedzip');
  assert.equal(r.entryName, 'gedcom.ged');
  assert.deepEqual([...r.bytes], [...GED]);
  assert.equal(r.others.files, 2);
});

test('several .ged files and no root gedcom.ged: refused, names listed', async () => {
  await rejects(extractGedcom(zip([{ name: 'a/one.ged', data: GED }, { name: 'b/two.GED', data: GED }])), /contains 2 GEDCOM files \("one\.ged", "two\.GED"\)/);
});

test('no .ged inside: refused', async () => {
  await rejects(extractGedcom(zip([{ name: 'photo.jpg', data: JPG }, { name: 'notes.txt', data: GED }])), /does not contain a GEDCOM \(\.ged\) file\. It holds 2 other files/);
  await rejects(extractGedcom(zip([])), /does not contain a GEDCOM/);
});

test('zip bomb, honest headers: refused on declared size and on ratio before inflating', async () => {
  const big = new Uint8Array(8 * 1024 * 1024); // 8 MB of zeros deflates to a few KB
  const z = zip([{ name: 'tree.ged', data: big }]);
  assert.ok(z.length < 20_000);
  await rejects(extractGedcom(z, { maxGedcomBytes: 1024 * 1024 }), /is 8388608 bytes; the limit is 1048576/);
  await rejects(extractGedcom(z), /claims to expand more than 200 times/);
});

test('zip bomb, lying headers: inflation stops at the declared size', async () => {
  const big = new Uint8Array(8 * 1024 * 1024);
  const z = zip([{ name: 'tree.ged', data: big, lie: { size: 500 } }]);
  await rejects(extractGedcom(z), /larger than the zip says/);
  // Declared size right at the limit, real size far beyond it.
  const z2 = zip([{ name: 'tree.ged', data: big, lie: { size: 4096 } }]);
  await rejects(extractGedcom(z2, { maxGedcomBytes: 4096 }), /expands past the 4096-byte limit/);
});

test('traversal and absolute names are never chosen and never written', async () => {
  for (const name of ['../../etc/evil.ged', '/abs/evil.ged', 'C:\\Users\\x\\evil.ged', 'a/../../evil.ged', '..\\evil.ged']) {
    await rejects(extractGedcom(zip([{ name, data: GED }])), /unsafe path/);
  }
  // An unsafe sibling does not block a safe GEDCOM, and is reported.
  const r = await extractGedcom(zip([{ name: '../../../tmp/payload.jpg', data: JPG }, { name: 'tree.ged', data: GED }]));
  assert.equal(r.others.unsafeNames, 1);
  assert.equal(r.entryName, 'tree.ged');
  // Control characters in a name are not echoed.
  await rejects(extractGedcom(zip([{ name: 'a\u0007b.ged', data: GED }])), /unsafe path/);
});

test('damaged, encrypted and unsupported archives are refused with a plain message', async () => {
  const ok = zip([{ name: 'tree.ged', data: GED }]);
  await rejects(extractGedcom(ok.subarray(0, ok.length - 30)), /incomplete or damaged/);
  await rejects(extractGedcom(zip([{ name: 'tree.ged', data: GED, lie: { flags: 0x0801 } }])), /password-protected/);
  await rejects(extractGedcom(zip([{ name: 'tree.ged', data: GED, lie: { method: 12 } }])), /compression method \(12\)/);
  await rejects(extractGedcom(zip([{ name: 'tree.ged', data: GED, lie: { crc32: 1 } }])), /checksum/);
  await rejects(extractGedcom(zip([{ name: 'tree.ged', data: GED, lie: { size: GED.length + 5 } }])), /not the size the zip says/);
  await rejects(extractGedcom(zip([{ name: 'tree.ged', data: GED, lie: { size: 0xffffffff } }])), /Zip64/);
  const corrupt = ok.slice();
  corrupt.fill(0xff, 40, 60); // inside the deflate stream
  await rejects(extractGedcom(corrupt), /could not be decompressed|checksum|not the size|larger than/);
  await rejects(extractGedcom(GED), /Not a zip file/);
});

test('entry count limit', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `m/${i}.jpg`, data: JPG, store: true }));
  assert.equal(listZip(zip(many)).length, 30);
  await rejects(extractGedcom(zip([...many, { name: 't.ged', data: GED }]), { maxEntries: 10 }), /lists 31 files; the limit is 10/);
});

test('a zip comment does not hide the end record', async () => {
  const r = await extractGedcom(zip([{ name: 'tree.ged', data: GED }], { comment: 'exported for testing '.repeat(50) }));
  assert.equal(r.bytes.length, GED.length);
});

test('adapter: zip goes through the same parser and the preview says what was skipped', async () => {
  const z = zip([{ name: 'Tree/media/ada.jpg', data: JPG }, { name: 'Tree/tree.ged', data: GED }]);
  const parsed = await gedcomFileAdapter.load({ bytes: z, fileName: 'Testperson Tree.zip' });
  const plain = await gedcomFileAdapter.load({ bytes: GED, fileName: 'tree.ged' });
  assert.equal(parsed.summary.stats.people, 2);
  assert.equal(parsed.summary.sha256, plain.summary.sha256, 'identity is the GEDCOM bytes, so re-importing the unzipped file replaces rather than duplicates');
  assert.equal(parsed.summary.fileName, 'tree.ged (in Testperson Tree.zip)');
  const w = parsed.summary.warnings.filter((x) => x.code.startsWith('zip_'));
  assert.deepEqual(w.map((x) => x.code), ['zip_archive', 'zip_media_not_imported']);
  assert.deepEqual(parsed.summary.warnings.slice(0, 2), w, 'the archive notes come first in the preview');
  assert.match(w[0].message, /^Read "tree\.ged" from a zip archive \(the only GEDCOM file in it\)\. 1 other file in the archive was not opened, imported or stored\.$/);
  // Privacy mode in the UI hides quoted text in warnings; the entry name must be inside quotes for that to cover it.
  assert.equal(w[0].message.replace(/"[^"]*"/g, '"[hidden]"').includes('tree.ged'), false);
  assert.match(w[1].message, /1 media file in the archive \(1 \.jpg\) was counted but not imported/);
  assert.equal(parsed.summary.warningCounts.info, plain.summary.warningCounts.info + 2);
  assert.equal(parsed.persons[0].extras.some((x) => x.value === 'media/ada.jpg'), true, 'the media reference is kept as written');
  await assert.rejects(gedcomFileAdapter.load({ bytes: zip([{ name: 'x.txt', data: GED }]), fileName: 'x.zip' }), (e: Error) => e instanceof ImportError && /does not contain a GEDCOM/.test(e.message));
});

test('reads an archive made by the system zip tool (data descriptors, extra fields)', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recordsift-zip-'));
  try {
    writeFileSync(join(dir, 'tree.ged'), GED);
    writeFileSync(join(dir, 'photo.jpg'), JPG);
    try { execFileSync('zip', ['-q', '-r', 'out.zip', 'tree.ged', 'photo.jpg'], { cwd: dir }); } catch { return; } // no zip tool on this machine
    const r = await extractGedcom(readFileSync(join(dir, 'out.zip')));
    assert.deepEqual([...r.bytes], [...GED]);
    assert.equal(r.others.media, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
