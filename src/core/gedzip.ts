// Reads the GEDCOM file out of a zip archive without unpacking anything else.
// Two layouts are accepted:
//   - GEDZIP (GEDCOM 7): the dataset is the entry named "gedcom.ged" at the root of the archive.
//     https://gedcom.io/specifications/FamilySearchGEDCOMv7.html#gedzip
//   - A zip with exactly one .ged file anywhere inside, which is how Ancestry delivers a tree export with media.
// Zip structure follows PKWARE APPNOTE 6.3.x (end of central directory, central directory, local file header):
//   https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
//
// Environment-neutral: no Node imports. Inflation uses the web-standard DecompressionStream('deflate-raw'),
// present in current browsers and in Node 20.12 and later, so the same module serves the server and a browser build.
// Nothing is written to disk and entry names are never used as paths. Only the chosen GEDCOM entry is inflated;
// every other entry is counted from the directory and left untouched.
// A zip can be given as bytes or as a ZipSource that reads ranges on demand, so an export with gigabytes of
// photos costs only its directory and the one GEDCOM entry in memory.

export class GedzipError extends Error {}

export const ZIP_LIMITS = {
  /** Directory entries read before giving up. An Ancestry export with media can hold several thousand files. */
  maxEntries: 20_000,
  /** Declared or actual uncompressed size of the GEDCOM entry. The caller normally passes its own import limit. */
  maxGedcomBytes: 50 * 1024 * 1024,
  /** Uncompressed to compressed ratio. GEDCOM text deflates about 5 to 15 times; raw deflate tops out near 1032. */
  maxRatio: 200,
  /** The ratio check only applies above this size, so a tiny, very repetitive file is not refused. */
  ratioFloorBytes: 1024 * 1024,
  /** Size of the directory at the end of the archive. 20,000 entries with long names fit many times over. */
  maxDirectoryBytes: 64 * 1024 * 1024,
};

/** Random access to a zip that is not held in memory, e.g. a file on disk. */
export interface ZipSource {
  size: number;
  /** Exactly `length` bytes starting at `offset`. Callers stay inside `size`; throw if the bytes are not there. */
  read(offset: number, length: number): Uint8Array;
}
const sourceOf = (z: Uint8Array | ZipSource): ZipSource => (z instanceof Uint8Array ? { size: z.length, read: (o, n) => z.subarray(o, o + n) } : z);

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc32: number;
  compressedSize: number;
  size: number;
  headerOffset: number;
  directory: boolean;
  /** Absolute, drive-lettered, containing a ".." segment or a control character. Never chosen. */
  unsafeName: boolean;
}

export interface GedzipResult {
  /** The GEDCOM bytes. */
  bytes: Uint8Array;
  /** Base name of the chosen entry, safe to show and store. */
  entryName: string;
  layout: 'gedzip' | 'single-gedcom';
  /** What else the archive holds. None of it is read. */
  others: { files: number; media: number; mediaExtensions: Record<string, number>; other: number; unsafeNames: number };
}

const EOCD_SIG = 0x06054b50, CEN_SIG = 0x02014b50, LOC_SIG = 0x04034b50;
const MEDIA = new Set(['jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'bmp', 'webp', 'heic', 'pdf', 'mp3', 'wav', 'm4a', 'mp4', 'mov', 'avi', 'wmv', 'mpg', 'mpeg', 'doc', 'docx', 'rtf', 'htm', 'html']);

/** True when the bytes start with a zip signature (local file header, or the end record of an empty archive). */
export function isZip(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 0x03 && b[3] === 0x04) || (b[2] === 0x05 && b[3] === 0x06));
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const baseName = (n: string) => n.split(/[\\/]/).filter(Boolean).pop() ?? n;
const ext = (n: string) => /\.([A-Za-z0-9]{1,8})$/.exec(n)?.[1].toLowerCase() ?? '';
// Shown in messages and stored as provenance: strip control characters and keep it short.
const show = (n: string) => baseName(n).replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 120);

function unsafe(name: string): boolean {
  if (/[\u0000-\u001f]/.test(name)) return true;
  if (/^[\\/]/.test(name) || /^[A-Za-z]:/.test(name)) return true;
  return name.split(/[\\/]/).some((seg) => seg === '..');
}

/** Read the central directory. Throws GedzipError on anything malformed, encrypted, split or zip64. */
export function listZip(zip: Uint8Array | ZipSource, maxEntries = ZIP_LIMITS.maxEntries): ZipEntry[] {
  const src = sourceOf(zip);
  // The end record is the last 22 bytes plus a comment of up to 65535 bytes.
  const tailStart = Math.max(0, src.size - 22 - 0xffff);
  const tail = src.read(tailStart, src.size - tailStart);
  let dv = view(tail);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) { at = i; break; }
  }
  if (at < 0) throw new GedzipError('This zip file is incomplete or damaged (no end-of-archive record).');
  /** Offset of the end record in the whole archive. The directory lies before it. */
  const eocd = tailStart + at;
  const disk = dv.getUint16(at + 4, true), cdDisk = dv.getUint16(at + 6, true);
  const count = dv.getUint16(at + 10, true);
  const cdSize = dv.getUint32(at + 12, true), cdOffset = dv.getUint32(at + 16, true);
  if (disk !== 0 || cdDisk !== 0) throw new GedzipError('Multi-part zip archives are not supported.');
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new GedzipError('Zip64 archives are not supported. Unzip the file and choose the .ged inside.');
  if (count > maxEntries) throw new GedzipError(`This zip lists ${count} files; the limit is ${maxEntries}. Unzip it and choose the .ged inside.`);
  if (cdOffset + cdSize > eocd) throw new GedzipError('This zip file is damaged (its directory runs past the end of the file).');
  if (eocd - cdOffset > ZIP_LIMITS.maxDirectoryBytes) throw new GedzipError('The list of files inside this zip is too large to read. Unzip it and choose the .ged inside.');

  // Everything from the start of the directory to the end record, addressed from 0 below.
  const b = cdOffset >= tailStart ? tail.subarray(cdOffset - tailStart, at) : src.read(cdOffset, eocd - cdOffset);
  dv = view(b);
  const end = b.length;
  const utf8 = new TextDecoder('utf-8');
  const out: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || dv.getUint32(p, true) !== CEN_SIG) throw new GedzipError('This zip file is damaged (bad directory entry).');
    const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
    const crc32 = dv.getUint32(p + 16, true), compressedSize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const headerOffset = dv.getUint32(p + 42, true);
    if (p + 46 + nameLen + extraLen + commentLen > end) throw new GedzipError('This zip file is damaged (directory entry runs past the directory).');
    // Names are UTF-8 when flag bit 11 is set and CP437 otherwise. Only the ASCII ".ged" suffix matters here,
    // and both encodings agree on ASCII, so one decoder is enough.
    const name = utf8.decode(b.subarray(p + 46, p + 46 + nameLen));
    out.push({ name, method, flags, crc32, compressedSize, size, headerOffset, directory: name.endsWith('/') || name.endsWith('\\'), unsafeName: unsafe(name) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

let table: Uint32Array | null = null;
export function crc32(b: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Inflate raw deflate data, stopping as soon as the output passes `max` bytes whatever the directory claimed. */
async function inflateRaw(data: Uint8Array, max: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new GedzipError('This environment cannot read compressed zip files. Unzip the file and choose the .ged inside.');
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  // Feed and close without awaiting: back-pressure and errors surface on the reader side.
  void writer.write(data as Uint8Array<ArrayBuffer>).then(() => writer.close()).catch(() => {});
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new GedzipError(`The GEDCOM file inside this zip expands past the ${max}-byte limit.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

/**
 * Find the GEDCOM entry of a zip and return its bytes.
 * Refuses: no .ged, several .ged with no root gedcom.ged, an unsafe entry name, encryption, unknown compression,
 * a size over the limit, a suspicious compression ratio, and contents that do not match the directory (size or CRC).
 */
export async function extractGedcom(archive: Uint8Array | ZipSource, limits: Partial<typeof ZIP_LIMITS> = {}): Promise<GedzipResult> {
  const lim = { ...ZIP_LIMITS, ...limits };
  const zip = sourceOf(archive);
  if (!isZip(zip.read(0, Math.min(4, zip.size)))) throw new GedzipError('Not a zip file.');
  const entries = listZip(zip, lim.maxEntries);
  // Finder adds "__MACOSX/._name" resource forks next to every file it zips; they are not GEDCOM files.
  const files = entries.filter((e) => !e.directory && !e.name.startsWith('__MACOSX/') && !baseName(e.name).startsWith('._'));
  const geds = files.filter((e) => /\.(ged|gedcom)$/i.test(e.name));
  const root = geds.filter((e) => e.name === 'gedcom.ged');
  let chosen: ZipEntry;
  let layout: GedzipResult['layout'];
  if (root.length === 1) { chosen = root[0]; layout = 'gedzip'; }
  else if (geds.length === 1) { chosen = geds[0]; layout = 'single-gedcom'; }
  else if (geds.length === 0) throw new GedzipError(`This zip does not contain a GEDCOM (.ged) file. It holds ${files.length} other ${files.length === 1 ? 'file' : 'files'}.`);
  else throw new GedzipError(`This zip contains ${geds.length} GEDCOM files (${geds.slice(0, 5).map((e) => `"${show(e.name).replace(/"/g, "'")}"`).join(', ')}${geds.length > 5 ? ', …' : ''}). Unzip it and choose the one you want.`);

  if (chosen.unsafeName) throw new GedzipError('The GEDCOM file inside this zip has an unsafe path (absolute, or containing ".."). Unzip it yourself and choose the .ged.');
  if (chosen.flags & 0x1) throw new GedzipError('This zip is password-protected. Unzip it and choose the .ged inside.');
  if (chosen.method !== 0 && chosen.method !== 8) throw new GedzipError(`The GEDCOM file inside this zip uses a compression method (${chosen.method}) that is not supported. Unzip it and choose the .ged inside.`);
  if (chosen.size === 0xffffffff || chosen.compressedSize === 0xffffffff) throw new GedzipError('Zip64 entries are not supported. Unzip the file and choose the .ged inside.');
  if (chosen.size > lim.maxGedcomBytes) throw new GedzipError(`The GEDCOM file inside this zip is ${chosen.size} bytes; the limit is ${lim.maxGedcomBytes}.`);
  if (chosen.size > lim.ratioFloorBytes && chosen.size > chosen.compressedSize * lim.maxRatio) {
    throw new GedzipError(`The GEDCOM file inside this zip claims to expand more than ${lim.maxRatio} times, which a real family tree does not. It was not opened.`);
  }

  const h = chosen.headerOffset;
  if (h + 30 > zip.size) throw new GedzipError('This zip file is damaged (bad file header).');
  const dv = view(zip.read(h, 30));
  if (dv.getUint32(0, true) !== LOC_SIG) throw new GedzipError('This zip file is damaged (bad file header).');
  const start = h + 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
  if (start + chosen.compressedSize > zip.size) throw new GedzipError('This zip file is damaged (file data runs past the end).');
  // Deflate never makes text meaningfully larger, so compressed data over the limit cannot hold a file under it.
  if (chosen.compressedSize > lim.maxGedcomBytes + 65536) throw new GedzipError(`The GEDCOM file inside this zip is over the ${lim.maxGedcomBytes}-byte limit.`);
  const data = zip.read(start, chosen.compressedSize);

  let bytes: Uint8Array;
  if (chosen.method === 0) {
    if (chosen.compressedSize !== chosen.size) throw new GedzipError('This zip file is damaged (stored size mismatch).');
    bytes = data.slice();
  } else {
    try {
      // Cap at the declared size plus one byte, so output longer than declared is caught without reading it all.
      bytes = await inflateRaw(data, Math.min(lim.maxGedcomBytes, chosen.size + 1));
    } catch (e) {
      if (e instanceof GedzipError && chosen.size + 1 > lim.maxGedcomBytes) throw e;
      if (e instanceof GedzipError) throw new GedzipError('The GEDCOM file inside this zip is larger than the zip says it is. It was not imported.');
      throw new GedzipError('The GEDCOM file inside this zip could not be decompressed (damaged data).');
    }
  }
  if (bytes.length !== chosen.size) throw new GedzipError('The GEDCOM file inside this zip is not the size the zip says it is. It was not imported.');
  if (crc32(bytes) !== chosen.crc32) throw new GedzipError('The GEDCOM file inside this zip failed its checksum (damaged data).');

  const rest = files.filter((e) => e !== chosen);
  const mediaExtensions: Record<string, number> = {};
  let media = 0;
  for (const e of rest) {
    const x = ext(e.name);
    if (MEDIA.has(x)) { media++; mediaExtensions[x] = (mediaExtensions[x] ?? 0) + 1; }
  }
  return {
    bytes, entryName: show(chosen.name), layout,
    others: { files: rest.length, media, mediaExtensions, other: rest.length - media, unsafeNames: entries.filter((e) => e.unsafeName).length },
  };
}
