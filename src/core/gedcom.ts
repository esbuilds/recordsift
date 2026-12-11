// GEDCOM tokenizer and mapper. Targets GEDCOM 5.5.1 with the common GEDCOM 7.0 line-level
// constructs (@VOID@ pointers, PHRASE on dates and pedigrees, SNOTE, EXID/UID kept as extras). Anything not interpreted is preserved as an `extra` and counted in `unsupportedTags`.
import { decodeAnsel } from './ansel.ts';
import { parseDate } from './dates.ts';
import type {
  Citation, Event, Extra, FamilyDoc, ImportWarning, ParentLink, ParsedDataset, Pedigree,
  PersonDoc, PlaceDoc, PlaceRef, Name, Severity, SourceDoc,
} from '../shared/types.ts';

export const LIMITS = {
  // `process` does not exist in the browser build, where the default always applies.
  maxBytes: Number((typeof process === 'undefined' ? undefined : process.env.RECORDSIFT_MAX_IMPORT_BYTES) ?? 50 * 1024 * 1024),
  maxLines: 3_000_000,
  maxLineLength: 32_768,
  maxDepth: 64,
  maxWarnings: 2000,
};

export interface Line {
  level: number; xref?: string; tag: string; value: string; line: number; children: Line[];
  /** The value began with the "@@" escape: its leading "@" is text, so the value is never a pointer. */
  literalAt?: boolean;
}

/** An import that cannot proceed. status 413 = over a size limit, 400 = the file is not usable as given. */
export class ImportError extends Error {
  status: 400 | 413;
  constructor(message: string, status: 400 | 413 = 413) { super(message); this.status = status; }
}

// SHA-256 (FIPS 180-4) in plain TypeScript. The parser runs both under Node and in a browser worker, and
// Web Crypto is async only, so one synchronous implementation keeps dataset, place and xref ids identical
// in both. tests/browser.test.ts checks it against node:crypto, including the padding boundaries.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const utf8 = new TextEncoder();

/** Hex SHA-256 of bytes, or of a string's UTF-8 encoding. */
export function sha256Hex(input: string | Uint8Array): string {
  const data = typeof input === 'string' ? utf8.encode(input) : input;
  const h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Int32Array(64);
  const block = (b: Uint8Array, o: number) => {
    for (let i = 0; i < 16; i++, o += 4) w[i] = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      w[i] = (w[i - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    let a = h[0], bb = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += bb; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  };
  const n = data.length, whole = n - (n % 64);
  for (let o = 0; o < whole; o += 64) block(data, o);
  // Final one or two blocks: the remaining bytes, 0x80, zero fill, then the bit length as a 64-bit big-endian integer.
  const rest = n - whole;
  const tail = new Uint8Array(rest + 9 <= 64 ? 64 : 128);
  tail.set(data.subarray(whole));
  tail[rest] = 0x80;
  const view = new DataView(tail.buffer);
  view.setUint32(tail.length - 8, Math.floor(n / 0x20000000));
  view.setUint32(tail.length - 4, (n << 3) >>> 0);
  for (let o = 0; o < tail.length; o += 64) block(tail, o);
  let out = '';
  for (let i = 0; i < 8; i++) out += (h[i] >>> 0).toString(16).padStart(8, '0');
  return out;
}
const sha = sha256Hex;

export function decode(buf: Uint8Array): { text: string; encoding: string; warnings: ImportWarning[] } {
  const warnings: ImportWarning[] = [];
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'UTF-8 (BOM)', warnings };
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'UTF-16LE', warnings };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'UTF-16BE', warnings };
  // UTF-16 without a byte-order mark. Every GEDCOM file starts with the line "0 HEAD", so the position of the zero bytes gives the order away.
  if (buf.length >= 4 && buf[0] === 0x30 && buf[1] === 0 && buf[2] === 0x20 && buf[3] === 0) return { text: new TextDecoder('utf-16le').decode(buf), encoding: 'UTF-16LE (no BOM)', warnings };
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0x30 && buf[2] === 0 && buf[3] === 0x20) return { text: new TextDecoder('utf-16be').decode(buf), encoding: 'UTF-16BE (no BOM)', warnings };
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 8192));
  const declared = /\n\s*1\s+CHAR\s+(\S+)/i.exec(head)?.[1]?.toUpperCase() ?? null;
  if (declared === 'ANSEL') {
    const a = decodeAnsel(buf);
    if (a.undecodable) warnings.push({ severity: 'warning', code: 'ansel_not_decoded', message: `File declares ANSEL. ${a.undecodable} byte${a.undecodable === 1 ? '' : 's'} had no known ANSEL meaning and appear${a.undecodable === 1 ? 's' : ''} as U+FFFD. Check the affected names, or re-export the file as UTF-8.` });
    return { text: a.text, encoding: 'ANSEL', warnings };
  }
  if (declared === 'ANSI' || declared === 'WINDOWS-1252' || declared === 'CP1252') {
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'Windows-1252', warnings };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: declared && declared !== 'UTF-8' ? `UTF-8 (declared ${declared})` : 'UTF-8', warnings };
  } catch {
    warnings.push({ severity: 'warning', code: 'encoding_fallback', message: `File is not valid UTF-8 (declared ${declared ?? 'nothing'}). Decoded as Windows-1252; check accented names.` });
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'Windows-1252 (fallback)', warnings };
  }
}

const LINE_RE = /^\s*(\d{1,3})\s+(?:(@[^@\s][^@]*@)\s+)?([A-Za-z0-9_]+)(?: (.*))?$/;

/** Split text into a tree of GEDCOM lines, merging CONC/CONT into their parent value. */
export function tokenize(text: string, warn: (w: ImportWarning) => void): { roots: Line[]; lines: string[] } {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > LIMITS.maxLines) throw new ImportError(`File has ${lines.length} lines; the limit is ${LIMITS.maxLines}.`);
  const roots: Line[] = [];
  const stack: Line[] = [];
  // "@@" stands for a literal "@". GEDCOM 7 doubles only an "@" that starts a line value; 5.x doubles every "@".
  // The leading form is undone for every file, the rest only once the header says the file is 5.x.
  let doubledEverywhere = false;
  for (let i = 0; i < lines.length; i++) {
    const src = lines[i];
    const lineNo = i + 1;
    if (!src.trim()) continue;
    if (src.length > LIMITS.maxLineLength) {
      warn({ severity: 'error', code: 'line_too_long', message: `Line exceeds ${LIMITS.maxLineLength} characters and was skipped.`, line: lineNo });
      continue;
    }
    const m = LINE_RE.exec(src);
    if (!m) {
      warn({ severity: 'warning', code: 'malformed_line', message: 'Line does not follow "level [xref] TAG [value]" and was skipped.', line: lineNo });
      continue;
    }
    const level = Number(m[1]);
    const node: Line = { level, xref: m[2], tag: m[3].toUpperCase(), value: m[4] ?? '', line: lineNo, children: [] };
    if (node.value.startsWith('@@')) { node.value = node.value.slice(1); node.literalAt = true; }
    if (doubledEverywhere && node.value.includes('@@')) node.value = node.value[0] + node.value.slice(1).replace(/@@/g, '@');
    if (level > LIMITS.maxDepth) {
      warn({ severity: 'error', code: 'too_deep', message: `Nesting level ${level} exceeds ${LIMITS.maxDepth}; line skipped.`, line: lineNo });
      continue;
    }
    if (level === 0) {
      roots.push(node);
      stack.length = 0;
      stack.push(node);
      continue;
    }
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    if (!parent) {
      warn({ severity: 'warning', code: 'orphan_line', message: 'Line has no enclosing record and was skipped.', line: lineNo });
      continue;
    }
    if (level > parent.level + 1) warn({ severity: 'warning', code: 'level_jump', message: `Level jumps from ${parent.level} to ${level}; attached to line ${parent.line}.`, line: lineNo });
    if (node.tag === 'CONT') { parent.value += '\n' + node.value; continue; }
    if (node.tag === 'CONC') { parent.value += node.value; continue; }
    parent.children.push(node);
    stack.push(node);
    if (level === 2 && node.tag === 'VERS' && parent.tag === 'GEDC' && stack[0]?.tag === 'HEAD') doubledEverywhere = /^[1-5]\./.test(node.value.trim());
  }
  return { roots, lines };
}

const EVENT_LABELS: Record<string, string> = {
  BIRT: 'Birth', CHR: 'Christening', BAPM: 'Baptism', DEAT: 'Death', BURI: 'Burial', CREM: 'Cremation',
  ADOP: 'Adoption', BARM: 'Bar mitzvah', BASM: 'Bat mitzvah', BLES: 'Blessing', CHRA: 'Adult christening',
  CONF: 'Confirmation', FCOM: 'First communion', ORDN: 'Ordination', NATU: 'Naturalization', EMIG: 'Emigration',
  IMMI: 'Immigration', CENS: 'Census', PROB: 'Probate', WILL: 'Will', GRAD: 'Graduation', RETI: 'Retirement',
  RESI: 'Residence', OCCU: 'Occupation', EDUC: 'Education', RELI: 'Religion', NATI: 'Nationality', TITL: 'Title',
  DSCR: 'Description', PROP: 'Property', FACT: 'Fact', EVEN: 'Event',
  MARR: 'Marriage', MARB: 'Marriage banns', MARC: 'Marriage contract', MARL: 'Marriage licence', MARS: 'Marriage settlement',
  ENGA: 'Engagement', DIV: 'Divorce', DIVF: 'Divorce filed', ANUL: 'Annulment',
};
const FAMILY_EVENT_TAGS = new Set(['MARR', 'MARB', 'MARC', 'MARL', 'MARS', 'ENGA', 'DIV', 'DIVF', 'ANUL', 'EVEN', 'CENS', 'RESI', 'FACT']);

function mapPedigree(v: string | undefined): { pedigree: Pedigree; raw?: string } | null {
  if (!v) return null;
  const u = v.trim().toUpperCase();
  const map: Record<string, Pedigree> = {
    BIRTH: 'birth', NATURAL: 'birth', BIOLOGICAL: 'birth', ADOPTED: 'adopted', FOSTER: 'foster',
    STEP: 'step', SEALING: 'sealing', OTHER: 'other', UNKNOWN: 'unspecified', PRIVATE: 'unspecified',
  };
  return { pedigree: map[u] ?? 'other', raw: v };
}

function parseCoord(v: string | undefined, pos: string, neg: string, max: number): number | null {
  if (!v) return null;
  const m = /^\s*([NSEW])?\s*(-?\d+(?:\.\d+)?)\s*$/i.exec(v);
  if (!m) return null;
  let n = Number(m[2]);
  const hemi = m[1]?.toUpperCase();
  if (hemi === neg) n = -Math.abs(n);
  else if (hemi && hemi !== pos) return null;
  return Math.abs(n) <= max ? n : null;
}

export function normalizePlaceLabel(raw: string) {
  return raw.replace(/\s+/g, ' ').split(',').map((p) => p.trim()).filter(Boolean).join(', ');
}

export function parseGedcom(buf: Uint8Array, fileName: string, datasetId?: string): ParsedDataset {
  if (buf.byteLength > LIMITS.maxBytes) throw new ImportError(`File is ${buf.byteLength} bytes; the limit is ${LIMITS.maxBytes}.`);
  const fileSha = sha(buf);
  const ds = datasetId ?? `ds_${fileSha.slice(0, 12)}`;
  const warnings: ImportWarning[] = [];
  let truncatedWarnings = 0;
  const warn = (w: ImportWarning) => (warnings.length < LIMITS.maxWarnings ? warnings.push(w) : truncatedWarnings++);

  const dec = decode(buf);
  dec.warnings.forEach(warn);
  const { roots, lines } = tokenize(dec.text, warn);
  if (!roots.some((r) => r.tag === 'HEAD')) warn({ severity: 'warning', code: 'no_header', message: 'No HEAD record found; this may not be a GEDCOM file.' });

  const features: Record<string, number> = {};
  const unsupported: Record<string, number> = {};
  const feat = (k: string) => (features[k] = (features[k] ?? 0) + 1);

  // ---- pass 1: index records by xref, allocate stable ids
  const safe = (x: string) => {
    const bare = x.replace(/^@|@$/g, '');
    return /^[A-Za-z0-9_-]{1,40}$/.test(bare) ? bare : 'x' + sha(bare).slice(0, 10);
  };
  const ids = new Map<string, string>(); // `${tag}:${xref}` -> id
  const notesByXref = new Map<string, string>();
  const recordIds = new Map<Line, string>();
  const repos = new Map(roots.filter((r) => r.tag === 'REPO' && r.xref).map((r) => [r.xref!, r]));
  const used = new Set<string>();
  let gedcomVersion: string | null = null;
  let producedBy: string | null = null;
  for (const r of roots) {
    if (r.tag === 'HEAD') {
      gedcomVersion = r.children.find((c) => c.tag === 'GEDC')?.children.find((c) => c.tag === 'VERS')?.value ?? null;
      producedBy = r.children.find((c) => c.tag === 'SOUR')?.value || null;
      continue;
    }
    if (r.tag === 'NOTE' || r.tag === 'SNOTE') {
      if (r.xref) notesByXref.set(r.xref, r.value);
      continue;
    }
    if (!['INDI', 'FAM', 'SOUR'].includes(r.tag)) continue;
    const prefix = r.tag === 'INDI' ? '' : r.tag === 'FAM' ? 'fam:' : 'src:';
    let id = `${ds}:${prefix}${r.xref ? safe(r.xref) : `L${r.line}`}`;
    // GEDCOM 7 allows a record with no identifier when nothing points to it, so that is only a note there.
    if (!r.xref) warn(gedcomVersion?.startsWith('7')
      ? { severity: 'info', code: 'missing_xref', message: `${r.tag} record has no identifier, which GEDCOM 7 allows when nothing points to it; assigned ${id}.`, line: r.line }
      : { severity: 'warning', code: 'missing_xref', message: `${r.tag} record has no identifier; assigned ${id}.`, line: r.line });
    if (used.has(id)) {
      warn({ severity: 'warning', code: 'duplicate_xref', message: `Identifier ${r.xref} is defined more than once; the later record was kept separately as ${id}~L${r.line} and is not linked by pointers.`, line: r.line, xref: r.xref });
      id = `${id}~L${r.line}`;
    } else if (r.xref) ids.set(`${r.tag}:${r.xref}`, id);
    used.add(id);
    recordIds.set(r, id);
  }

  const resolve = (tag: string, ptr: string, line: number, from?: string): string | null => {
    const id = ids.get(`${tag}:${ptr}`);
    if (!id) warn({ severity: 'warning', code: 'unresolved_reference', message: `Pointer ${ptr} does not match any ${tag} record${from ? ` (referenced from ${from})` : ''}.`, line, xref: ptr });
    return id ?? null;
  };
  const isPtr = (n: Line) => !n.literalAt && /^@[^@#\s][^@]*@$/.test(n.value.trim());
  // GEDCOM 7: @VOID@ says "there is a record here, but it is not in this file". It is a statement, not a broken pointer.
  const isVoid = (n: Line) => !n.literalAt && n.value.trim() === '@VOID@';
  const isNote = (tag: string) => tag === 'NOTE' || tag === 'SNOTE';
  const voided = (bucket: string[] | undefined, tag: string) => { bucket?.push(tag); feat('Explicitly unknown pointers (@VOID@)'); };

  const extra = (bucket: Extra[], node: Line, path: string) => {
    const p = `${path}.${node.tag}`;
    unsupported[p] = (unsupported[p] ?? 0) + 1;
    if (node.tag === 'EXID' || node.tag === 'UID' || node.tag === '_UID') feat('External identifiers (EXID/UID), kept as written');
    const flat = (n: Line, prefix: string) => {
      bucket.push({ line: n.line, path: prefix, value: n.value });
      n.children.forEach((c) => flat(c, `${prefix}.${c.tag}`));
    };
    flat(node, p);
  };

  const noteText = (n: Line, ownerXref?: string): string | null => {
    if (isVoid(n)) { voided(undefined, n.tag); return null; }
    if (isPtr(n)) {
      if (n.tag === 'SNOTE') feat('Shared notes (SNOTE pointer)');
      const t = notesByXref.get(n.value.trim());
      if (t === undefined) warn({ severity: 'warning', code: 'unresolved_reference', message: `Note pointer ${n.value} does not match any NOTE record.`, line: n.line, xref: ownerXref });
      return t ?? null;
    }
    return n.value;
  };

  const citation = (n: Line, id: string, ownerXref: string | undefined, extras: Extra[], path: string): Citation => {
    const c: Citation = { id, sourceId: null, notes: [], line: n.line };
    if (isVoid(n)) {
      c.sourceXref = '@VOID@';
      voided(undefined, 'SOUR');
    } else if (isPtr(n)) {
      c.sourceXref = n.value.trim();
      c.sourceId = resolve('SOUR', c.sourceXref, n.line, ownerXref);
      feat('Source citations (pointer)');
    } else {
      c.text = n.value;
      feat('Source citations (inline text)');
    }
    for (const s of n.children) {
      if (s.tag === 'PAGE') c.page = s.value;
      else if (s.tag === 'QUAY') c.quality = s.value;
      else if (s.tag === 'TEXT') c.text = [c.text, s.value].filter(Boolean).join('\n');
      else if (s.tag === 'DATA') {
        for (const d of s.children) {
          if (d.tag === 'TEXT') c.text = [c.text, d.value].filter(Boolean).join('\n');
          else extra(extras, d, `${path}.SOUR.DATA`);
        }
      } else if (isNote(s.tag)) { const t = noteText(s, ownerXref); if (t) c.notes.push(t); }
      else extra(extras, s, `${path}.SOUR`);
    }
    return c;
  };

  const placeByRaw = new Map<string, PlaceDoc>();
  const placeRef = (n: Line, extras: Extra[], path: string): PlaceRef | null => {
    const raw = n.value.trim();
    if (!raw) return null;
    let p = placeByRaw.get(raw);
    if (!p) {
      p = { id: `${ds}:pl:${sha(raw).slice(0, 12)}`, raw, label: normalizePlaceLabel(raw), lat: null, lon: null, coordBasis: null, coordSource: null };
      placeByRaw.set(raw, p);
    }
    for (const s of n.children) {
      if (s.tag === 'MAP') {
        const lat = parseCoord(s.children.find((c) => c.tag === 'LATI')?.value, 'N', 'S', 90);
        const lon = parseCoord(s.children.find((c) => c.tag === 'LONG')?.value, 'E', 'W', 180);
        if (lat === null || lon === null) {
          warn({ severity: 'warning', code: 'bad_coordinates', message: `Coordinates for "${raw}" could not be read and were ignored.`, line: s.line });
        } else if (p.lat === null) {
          Object.assign(p, { lat, lon, coordBasis: `MAP/LATI/LONG in imported file (line ${s.line})`, coordSource: 'import' });
          feat('Place coordinates (MAP)');
        } else if (Math.abs(p.lat - lat) > 1e-4 || Math.abs((p.lon ?? 0) - lon) > 1e-4) {
          warn({ severity: 'info', code: 'conflicting_coordinates', message: `"${raw}" has different coordinates at lines ${p.coordBasis?.match(/\d+/)?.[0]} and ${s.line}; the first was kept.`, line: s.line });
        }
      } else if (s.tag !== 'FORM') extra(extras, s, `${path}.PLAC`);
    }
    return { id: p.id, raw };
  };

  const event = (n: Line, ownerKind: 'person' | 'family', ownerId: string, idx: number, extras: Extra[], path: string, xref?: string): Event => {
    const id = `${ownerId}:e${idx}`;
    const e: Event = {
      id, ownerKind, ownerId, tag: n.tag, label: EVENT_LABELS[n.tag] ?? n.tag, date: null, place: null,
      citations: [], notes: [], line: n.line, basis: 'stated',
    };
    const v = n.value.trim();
    if (v && v !== 'Y') e.value = v;
    let ci = 0;
    for (const s of n.children) {
      switch (s.tag) {
        case 'DATE': {
          e.date = parseDate(s.value);
          const phraseOnly = e.date.kind === 'unknown'; // GEDCOM 7: empty DATE carrying only a PHRASE
          for (const d of s.children) {
            if (d.tag === 'PHRASE' && d.value.trim()) {
              // GEDCOM 7 DATE.PHRASE: the wording of the original record, kept next to the parsed value
              e.date = e.date.kind === 'unknown'
                ? { kind: 'unparsed', raw: e.date.raw, lo: null, hi: null, label: `"${d.value}" (not interpreted)`, note: 'date phrase only', phrase: d.value }
                : { ...e.date, phrase: e.date.phrase ? `${e.date.phrase}; ${d.value}` : d.value };
              feat('Date phrases (DATE.PHRASE)');
            } else extra(extras, d, `${path}.${n.tag}.DATE`);
          }
          if (e.date.kind !== 'unparsed') {
            if (e.date.calendar === 'JULIAN') feat('Julian calendar dates (converted)');
            if (e.date.calendar === 'HEBREW') feat('Hebrew calendar dates (converted)');
            if (e.date.calendar === 'FRENCH_R') feat('French Republican calendar dates (converted)');
          }
          if (e.date.kind === 'unparsed' && !phraseOnly) warn({ severity: 'info', code: 'unparsed_date', message: `Date "${s.value}" was kept as written but not interpreted${e.date.note ? ` (${e.date.note})` : ''}.`, line: s.line, xref });
          break;
        }
        case 'PLAC': e.place = placeRef(s, extras, `${path}.${n.tag}`); break;
        case 'TYPE': e.type = s.value; if (n.tag === 'EVEN' || n.tag === 'FACT') e.label = s.value || e.label; break;
        case 'AGE': e.age = s.value; break;
        case 'CAUS': e.cause = s.value; break;
        case 'SOUR': e.citations.push(citation(s, `${id}:c${ci++}`, xref, extras, `${path}.${n.tag}`)); break;
        case 'NOTE': case 'SNOTE': { const t = noteText(s, xref); if (t) e.notes.push(t); break; }
        case 'FAMC': break; // ADOP.FAMC handled by the caller
        default: extra(extras, s, `${path}.${n.tag}`);
      }
    }
    // EVEN/FACT labels are free text from the file; the preview counts them by tag so no imported text leaks there.
    feat(n.tag === 'EVEN' || n.tag === 'FACT' ? `Custom ${n.tag} events` : `${e.label} events`);
    return e;
  };

  const persons: PersonDoc[] = [];
  const families: FamilyDoc[] = [];
  const sources: SourceDoc[] = [];
  const rawRecords = new Map<string, { text: string; line: number }>();
  // child-family assertions gathered from both directions
  type ChildLink = { via: 'FAM' | 'INDI' | 'ADOP'; childId: string; familyId: string; pedi?: string; pediPhrase?: string; frel?: string; mrel?: string; adopBy?: string; line: number };
  const childLinks: ChildLink[] = [];
  const partnerClaims: { personId: string; familyId: string; line: number }[] = [];
  let eventCount = 0, citationCount = 0, noteCount = 0;

  const recordEnd = (r: Line): number => {
    let end = r.line;
    const walk = (n: Line) => { end = Math.max(end, n.line); n.children.forEach(walk); };
    walk(r);
    // include trailing CONC/CONT lines that were merged into values
    while (end < lines.length && /^\s*\d+\s+(CONC|CONT)\b/.test(lines[end] ?? '')) end++;
    return end;
  };

  for (const r of roots) {
    const id = recordIds.get(r);
    if (!id) {
      if (!['HEAD', 'TRLR', 'NOTE', 'SNOTE'].includes(r.tag)) unsupported[r.tag] = (unsupported[r.tag] ?? 0) + 1;
      continue;
    }
    rawRecords.set(id, { text: lines.slice(r.line - 1, recordEnd(r)).join('\n'), line: r.line });

    if (r.tag === 'INDI') {
      const p: PersonDoc = { id, xref: r.xref ?? '', sex: [], names: [], events: [], citations: [], notes: [], extras: [], line: r.line };
      let ei = 0, ci = 0;
      for (const c of r.children) {
        if (c.tag === 'NAME') {
          const nid = `${id}:n${p.names.length}`;
          const slash = /^(.*?)\/(.*?)\/(.*)$/.exec(c.value);
          const nm: Name = {
            id: nid, full: c.value.replace(/\//g, '').replace(/\s+/g, ' ').trim() || '(no name given)',
            given: slash ? slash[1].trim() || undefined : c.value.trim() || undefined,
            surname: slash ? slash[2].trim() || undefined : undefined,
            primary: p.names.length === 0, citations: [],
          };
          let nci = 0;
          for (const s of c.children) {
            if (s.tag === 'GIVN') nm.given = s.value;
            else if (s.tag === 'SURN') nm.surname = s.value;
            else if (s.tag === 'TYPE') nm.type = s.value;
            else if (s.tag === 'SOUR') nm.citations.push(citation(s, `${nid}:c${nci++}`, r.xref, p.extras, 'INDI.NAME'));
            else if (isNote(s.tag)) { const t = noteText(s, r.xref); if (t) p.notes.push(t); }
            else extra(p.extras, s, 'INDI.NAME'); // NPFX, NSFX, NICK, SPFX, TRAN ... kept verbatim
          }
          citationCount += nm.citations.length;
          if (!nm.primary) feat('Alternate names');
          p.names.push(nm);
        } else if (c.tag === 'SEX') p.sex.push(c.value.trim());
        else if ((c.tag === 'FAMC' || c.tag === 'FAMS') && isVoid(c)) {
          voided((p.explicitUnknown ??= []), c.tag);
          c.children.forEach((x) => extra(p.extras, x, `INDI.${c.tag}`));
        } else if (c.tag === 'FAMC' && isPtr(c)) {
          const fid = resolve('FAM', c.value.trim(), c.line, r.xref);
          if (fid) {
            const get = (t: string) => c.children.find((x) => x.tag === t)?.value;
            const pedi = c.children.find((x) => x.tag === 'PEDI');
            const pediPhrase = pedi?.children.find((x) => x.tag === 'PHRASE')?.value.trim() || undefined;
            childLinks.push({ via: 'INDI', childId: id, familyId: fid, pedi: pedi?.value, pediPhrase, frel: get('_FREL'), mrel: get('_MREL'), line: c.line });
            if (pedi?.value) feat('Pedigree (FAMC.PEDI)');
            if (pediPhrase) feat('Pedigree phrases (PEDI.PHRASE)');
            pedi?.children.filter((x) => x.tag !== 'PHRASE').forEach((x) => extra(p.extras, x, 'INDI.FAMC.PEDI'));
            c.children.filter((x) => !['PEDI', '_FREL', '_MREL'].includes(x.tag)).forEach((x) => extra(p.extras, x, 'INDI.FAMC'));
          }
        } else if (c.tag === 'FAMS' && isPtr(c)) {
          const fid = resolve('FAM', c.value.trim(), c.line, r.xref);
          if (fid) partnerClaims.push({ personId: id, familyId: fid, line: c.line });
          c.children.forEach((x) => extra(p.extras, x, 'INDI.FAMS'));
        } else if (c.tag === 'SOUR') { p.citations.push(citation(c, `${id}:c${ci++}`, r.xref, p.extras, 'INDI')); citationCount++; }
        else if (isNote(c.tag)) { const t = noteText(c, r.xref); if (t) p.notes.push(t); }
        else if (EVENT_LABELS[c.tag] && !['MARR', 'MARB', 'MARC', 'MARL', 'MARS', 'ENGA', 'DIV', 'DIVF', 'ANUL'].includes(c.tag)) {
          const e = event(c, 'person', id, ei++, p.extras, 'INDI', r.xref);
          if (c.tag === 'ADOP') {
            const famc = c.children.find((x) => x.tag === 'FAMC');
            if (famc && isVoid(famc)) voided((p.explicitUnknown ??= []), 'ADOP.FAMC');
            else if (famc && isPtr(famc)) {
              const fid = resolve('FAM', famc.value.trim(), famc.line, r.xref);
              if (fid) childLinks.push({ via: 'ADOP', childId: id, familyId: fid, adopBy: famc.children.find((x) => x.tag === 'ADOP')?.value?.toUpperCase() || 'BOTH', line: famc.line });
            }
          }
          citationCount += e.citations.length;
          p.events.push(e);
        } else extra(p.extras, c, 'INDI');
      }
      if (!p.names.length) p.names.push({ id: `${id}:n0`, full: '(no name given)', primary: true, citations: [] });
      if (new Set(p.sex).size > 1) feat('Conflicting SEX values');
      eventCount += p.events.length;
      noteCount += p.notes.length;
      persons.push(p);
    } else if (r.tag === 'FAM') {
      const f: FamilyDoc = { id, xref: r.xref ?? '', partners: [], partnerRoles: {}, children: [], events: [], citations: [], notes: [], extras: [], line: r.line };
      let ei = 0, ci = 0;
      for (const c of r.children) {
        if ((c.tag === 'HUSB' || c.tag === 'WIFE' || c.tag === 'CHIL') && isVoid(c)) {
          // The file states that this partner or child exists but gives no record. Kept as a fact about the family.
          voided((f.explicitUnknown ??= []), c.tag);
          c.children.forEach((x) => extra(f.extras, x, `FAM.${c.tag}`));
        } else if ((c.tag === 'HUSB' || c.tag === 'WIFE') && isPtr(c)) {
          const pid = resolve('INDI', c.value.trim(), c.line, r.xref);
          if (pid && !f.partners.includes(pid)) { f.partners.push(pid); f.partnerRoles[pid] = c.tag; }
          c.children.forEach((x) => extra(f.extras, x, `FAM.${c.tag}`));
        } else if (c.tag === 'CHIL' && isPtr(c)) {
          const pid = resolve('INDI', c.value.trim(), c.line, r.xref);
          if (pid) {
            const get = (t: string) => c.children.find((x) => x.tag === t)?.value;
            childLinks.push({ via: 'FAM', childId: pid, familyId: id, frel: get('_FREL'), mrel: get('_MREL'), line: c.line });
            if (get('_FREL') || get('_MREL')) feat('Per-parent relationship (_FREL/_MREL)');
            c.children.filter((x) => !['_FREL', '_MREL'].includes(x.tag)).forEach((x) => extra(f.extras, x, 'FAM.CHIL'));
          }
        } else if (c.tag === 'SOUR') { f.citations.push(citation(c, `${id}:c${ci++}`, r.xref, f.extras, 'FAM')); citationCount++; }
        else if (isNote(c.tag)) { const t = noteText(c, r.xref); if (t) f.notes.push(t); }
        else if (FAMILY_EVENT_TAGS.has(c.tag)) {
          const e = event(c, 'family', id, ei++, f.extras, 'FAM', r.xref);
          citationCount += e.citations.length;
          f.events.push(e);
        } else extra(f.extras, c, 'FAM');
      }
      eventCount += f.events.length;
      noteCount += f.notes.length;
      families.push(f);
    } else if (r.tag === 'SOUR') {
      const s: SourceDoc = { id, xref: r.xref ?? '', notes: [], extras: [], line: r.line };
      for (const c of r.children) {
        if (c.tag === 'TITL') s.title = c.value;
        else if (c.tag === 'AUTH') s.author = c.value;
        else if (c.tag === 'PUBL') s.publication = c.value;
        else if (c.tag === 'TEXT') s.text = c.value;
        else if (c.tag === 'ABBR' && !s.title) s.title = c.value;
        else if (c.tag === 'REPO' && isVoid(c)) voided(undefined, 'REPO');
        else if (c.tag === 'REPO') {
          const repo = repos.get(c.value.trim());
          s.repository = repo?.children.find((x) => x.tag === 'NAME')?.value ?? c.value;
        } else if (isNote(c.tag)) { const t = noteText(c, r.xref); if (t) s.notes.push(t); }
        else extra(s.extras, c, 'SOUR');
      }
      sources.push(s);
    }
  }

  // ---- reconcile family membership (both directions) and derive per-parent links
  const famById = new Map(families.map((f) => [f.id, f]));
  for (const pc of partnerClaims) {
    const f = famById.get(pc.familyId)!;
    if (!f.partners.includes(pc.personId)) {
      f.partners.push(pc.personId);
      f.partnerRoles[pc.personId] = 'FAMS';
      warn({ severity: 'info', code: 'one_sided_link', message: `Person lists family ${f.xref} as a partnership (FAMS) but the family does not list them; the link was kept.`, line: pc.line });
    }
  }
  const merged = new Map<string, ChildLink & { vias: Set<string> }>();
  for (const l of childLinks) {
    const k = `${l.childId}|${l.familyId}`;
    const m: ChildLink & { vias: Set<string> } = merged.get(k) ?? { via: l.via, childId: l.childId, familyId: l.familyId, line: l.line, vias: new Set<string>() };
    m.pedi ??= l.pedi; m.pediPhrase ??= l.pediPhrase; m.frel ??= l.frel; m.mrel ??= l.mrel; m.adopBy ??= l.adopBy;
    m.vias.add(l.via);
    merged.set(k, m);
  }

  const parentLinks: ParentLink[] = [];
  for (const m of merged.values()) {
    const f = famById.get(m.familyId)!;
    if (!f.children.includes(m.childId)) f.children.push(m.childId);
    if (m.vias.has('INDI') && !m.vias.has('FAM')) warn({ severity: 'info', code: 'one_sided_link', message: `Person lists family ${f.xref} as their parents' family (FAMC) but the family has no matching CHIL line; the link was kept.`, line: m.line });
    if (m.vias.has('FAM') && !m.vias.has('INDI') && !m.vias.has('ADOP')) warn({ severity: 'info', code: 'one_sided_link', message: `Family ${f.xref} lists a child (CHIL) whose record has no matching FAMC line; the link was kept.`, line: m.line });
    for (const parentId of f.partners) {
      const role = f.partnerRoles[parentId];
      const perParent = role === 'HUSB' ? m.frel : role === 'WIFE' ? m.mrel : undefined;
      let ped = mapPedigree(perParent) ?? mapPedigree(m.pedi);
      // PEDI.PHRASE (GEDCOM 7) is the file's own wording for the link; it is kept with the raw value.
      if (ped && !perParent && m.pediPhrase) ped = { ...ped, raw: `${ped.raw} (${m.pediPhrase})` };
      if (!ped && m.adopBy) {
        const applies = m.adopBy === 'BOTH' || m.adopBy === role;
        if (applies) { ped = { pedigree: 'adopted', raw: `ADOP.FAMC (${m.adopBy})` }; feat('Adoption via ADOP.FAMC'); }
      }
      parentLinks.push({ childId: m.childId, parentId, familyId: f.id, pedigree: ped?.pedigree ?? 'unspecified', pedigreeRaw: ped?.raw });
    }
  }
  for (const l of parentLinks) if (l.pedigree !== 'unspecified') feat(`Parent links: ${l.pedigree}`);

  // ---- cycle detection on parent links (a person must not be their own ancestor)
  const parentsOf = new Map<string, string[]>();
  for (const l of parentLinks) (parentsOf.get(l.childId) ?? parentsOf.set(l.childId, []).get(l.childId)!).push(l.parentId);
  const state = new Map<string, 1 | 2>();
  let cycles = 0;
  for (const start of parentsOf.keys()) {
    if (state.has(start)) continue;
    const stack: [string, number][] = [[start, 0]];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const ps = parentsOf.get(top[0]) ?? [];
      if (top[1] >= ps.length) { state.set(top[0], 2); stack.pop(); continue; }
      const next = ps[top[1]++];
      const s = state.get(next);
      if (s === 1) {
        if (cycles++ < 20) warn({ severity: 'error', code: 'relationship_cycle', message: `Parent links form a loop: ${persons.find((p) => p.id === next)?.xref ?? next} is recorded as their own ancestor. Traversals stop at the loop.`, xref: persons.find((p) => p.id === next)?.xref });
      } else if (!s) { state.set(next, 1); stack.push([next, 0]); }
    }
  }

  if (truncatedWarnings) warnings.push({ severity: 'info', code: 'warnings_truncated', message: `${truncatedWarnings} further warnings were not listed.` });
  const places = [...placeByRaw.values()];
  const warningCounts = { error: 0, warning: 0, info: 0 } as Record<Severity, number>;
  for (const w of warnings) warningCounts[w.severity]++;

  return {
    summary: {
      fileName, sha256: fileSha, bytes: buf.byteLength, encoding: dec.encoding, gedcomVersion, producedBy,
      stats: {
        people: persons.length, families: families.length, events: eventCount, sources: sources.length,
        citations: citationCount, notes: noteCount, places: places.length,
        placesWithCoordinates: places.filter((p) => p.lat !== null).length, lines: lines.length,
      },
      supportedFeatures: features, unsupportedTags: unsupported, warnings, warningCounts,
    },
    persons, families, parentLinks, sources, places, rawRecords,
  };
}
