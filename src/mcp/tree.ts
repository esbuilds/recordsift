// Opens whatever file the user picked for the MCP server: a GEDCOM file, a zip that holds one, or the SQLite
// database the app created. The file is only ever read. A GEDCOM or zip is imported into an in-memory database
// once and served from that snapshot; the app's database is opened read-only and stays live.
//
// People choose all sorts of things in a file picker, so every way this can fail ends in an OpenError whose
// message is a full sentence for someone who has never heard of GEDCOM encodings or SQLite.
import { closeSync, openSync, readSync, statSync, type Stats } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getHeapStatistics } from 'node:v8';
import { openDb, commitImport, type Db } from '../core/db.ts';
import { parseZipEntry } from '../core/adapter.ts';
import { parseGedcom, ImportError, LIMITS } from '../core/gedcom.ts';
import { extractGedcom, GedzipError, isZip, type ZipSource } from '../core/gedzip.ts';
import { indexNameCodes } from '../core/service.ts';
import type { ParsedDataset } from '../shared/types.ts';

/** The chosen file cannot be used. The message is shown to the user as written. */
export class OpenError extends Error {}

const PICK = 'Choose a GEDCOM file (.ged), a .zip export that contains one, or the database the Recordsift app created. In Claude Desktop the setting is under Settings > Extensions > Recordsift > Configure.';
const RESTART = 'To read the file again, turn the Recordsift extension off and on in Claude Desktop (or restart the MCP server).';
/**
 * Measured on synthetic trees: parsing and storing a GEDCOM file peaks at 30 to 45 times its size in JavaScript
 * heap (a 43 MB file with 245,000 people reached 1.2 to 2.0 GB). Running out of heap kills the process with no
 * message, so a file that cannot fit is refused first.
 */
const HEAP_BYTES_PER_FILE_BYTE = 45;

const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** "File is 53484969 bytes; the limit is 52428800." reads better as megabytes. */
const plainSizes = (m: string) => (/bytes?\b/.test(m) ? m.replace(/\b(\d{5,})(?:[ -]bytes?)?/g, (_, n) => mb(Number(n))) : m);

/**
 * What a settings box may hold instead of a bare path: surrounding quotes (Windows "Copy as path" adds them),
 * stray spaces, a file:// URL, a leading "~", or a ${user_config...} template the client never filled in.
 */
export function cleanPath(raw: string | undefined): string {
  let p = (raw ?? '').trim();
  const quoted = /^"(.*)"$|^'(.*)'$/.exec(p);
  if (quoted) p = (quoted[1] ?? quoted[2]).trim();
  if (!p || /^\$\{[^}]*\}$/.test(p)) throw new OpenError(`No family tree file has been chosen yet. ${PICK}`);
  if (/^file:\/\//i.test(p)) {
    try { p = fileURLToPath(p); } catch { /* not a usable URL: keep it and report it as not found */ }
  }
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home && /^~(?=$|[\\/])/.test(p)) p = home + p.slice(1);
  return p;
}

export interface TreeSource {
  file: string;
  /** "snapshot": a GEDCOM or zip read once into memory. "database": the app's database, read live. */
  kind: 'snapshot' | 'database';
  readAt: string;
  note: string;
}
interface Loaded { db: Db; path: string; stamp: string; source: TreeSource }

export interface TreeHandle {
  /** Open the file on first use. Rejects with OpenError when it cannot be used. */
  get(): Promise<Loaded>;
  /** Where the data came from, once loaded. */
  source(): TreeSource | null;
  /** A sentence for tool results when the snapshot in memory no longer matches the file on disk. */
  staleNote(): string | null;
}

const stampOf = (st: Stats) => `${st.size}:${st.mtimeMs}:${st.ino}`;
const stampAt = (path: string) => { try { return stampOf(statSync(path)); } catch { return 'missing'; } };

/** Read ranges of an open file. Used for zips, which can be far larger than the GEDCOM inside them. */
function fileSource(fd: number, size: number): ZipSource {
  return {
    size,
    read(offset, length) {
      const out = Buffer.allocUnsafe(length);
      let got = 0;
      while (got < length) {
        const n = readSync(fd, out, got, length - got, offset + got);
        if (n === 0) throw new OpenError('The file changed while it was being read. Wait until it has finished copying or downloading, then ask again.');
        got += n;
      }
      return out;
    },
  };
}

/**
 * heap_size_limit also counts the young generation, which holds only short-lived objects: about 48 MB on Node 22
 * and 23, 192 MB on Node 24 (measured with --max-old-space-size=64: limits of 112 MB and 256 MB). A tree has to fit
 * in what is left after that and after what is already in use, so the largest reservation seen is subtracted.
 */
const YOUNG_GENERATION_RESERVE = 192 * 1024 * 1024;

function refuseIfTooBigForMemory(name: string, bytes: number) {
  const h = getHeapStatistics();
  const limit = Math.max(0, h.heap_size_limit - YOUNG_GENERATION_RESERVE - h.used_heap_size);
  if (bytes * HEAP_BYTES_PER_FILE_BYTE <= limit) return;
  throw new OpenError(`${name} holds a ${mb(bytes)} family tree, which is more than this computer's memory allows the extension to load${limit / HEAP_BYTES_PER_FILE_BYTE >= 1024 * 1024 ? ` (about ${mb(Math.floor(limit / HEAP_BYTES_PER_FILE_BYTE))})` : ''}. Export a smaller branch of the tree from your genealogy program and choose that file.`);
}

function openDatabase(path: string, name: string): Db {
  let db: Db | null = null;
  let tables = 0;
  try {
    db = openDb(path, { readOnly: true });
    tables = (db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('datasets', 'persons', 'families', 'sources')").get() as { n: number }).n;
  } catch (e) {
    try { db?.close(); } catch { /* already closed */ }
    throw new OpenError(`${name} looks like a database but could not be opened (${(e as Error).message}). It may be damaged or still being copied. ${PICK}`);
  }
  if (tables < 4) {
    db.close();
    throw new OpenError(`${name} is a database, but not one the Recordsift app created: it has no family tree tables. ${PICK}`);
  }
  return db;
}

async function load(path: string, log: (m: string) => void): Promise<Loaded> {
  const name = basename(path) || path;
  const t0 = performance.now();
  let st: Stats;
  try { st = statSync(path); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP' || code === 'ENAMETOOLONG') throw new OpenError(`The family tree file was not found at ${path}. It may have been moved, renamed or deleted, or it is on a drive that is not connected. ${PICK}`);
    throw e;
  }
  if (st.isDirectory()) throw new OpenError(`${name} is a folder, not a file. ${PICK}`);
  // A pipe or device would block on open or never end.
  if (!st.isFile()) throw new OpenError(`${name} is not an ordinary file. ${PICK}`);
  if (st.size === 0) throw new OpenError(`${name} is empty (0 bytes). Export the tree again from your genealogy program, then choose the new file.`);
  const stamp = stampOf(st);
  const readAt = new Date().toISOString();

  let parsed: ParsedDataset;
  const fd = openSync(path, 'r');
  try {
    const file = fileSource(fd, st.size);
    const head = file.read(0, Math.min(16, st.size));
    if (Buffer.from(head).toString('latin1') === 'SQLite format 3\0') {
      const db = openDatabase(path, name);
      log(`opened the database ${name} read-only`);
      return { db, path, stamp, source: { file: name, kind: 'database', readAt, note: 'The Recordsift app database, opened read-only. Imports made in the app show up here without a restart.' } };
    }
    if (isZip(head)) {
      // Only the directory and the one GEDCOM entry are read, so photos and documents in the zip cost nothing.
      const zip = await extractGedcom(file, { maxGedcomBytes: LIMITS.maxBytes });
      refuseIfTooBigForMemory(name, zip.bytes.length);
      parsed = parseZipEntry(zip, name);
    } else {
      // Same cap as an upload to the app.
      if (st.size > LIMITS.maxBytes) throw new OpenError(`${name} is ${mb(st.size)} and the limit for a GEDCOM file is ${mb(LIMITS.maxBytes)}. Export a smaller branch of the tree from your genealogy program and choose that file.`);
      refuseIfTooBigForMemory(name, st.size);
      parsed = parseGedcom(file.read(0, st.size), name);
    }
  } finally { closeSync(fd); }

  // The app shows a preview with warnings before anything is stored; here there is none, so a file with nobody in it is refused.
  if (!parsed.summary.stats.people) throw new OpenError(`${name} has no people in it, so it does not look like a GEDCOM family tree. ${PICK}`);
  const db = openDb(':memory:');
  const id = `ds_${parsed.summary.sha256.slice(0, 12)}`;
  commitImport(db, parsed, { id, name: parsed.summary.fileName, kind: 'import' });
  indexNameCodes(db, id);
  const c = parsed.summary.warningCounts;
  log(`read ${name} into memory in ${((performance.now() - t0) / 1000).toFixed(1)} s: ${parsed.summary.stats.people} people, ${parsed.summary.stats.families} families, encoding ${parsed.summary.encoding}, ${c.error} errors and ${c.warning} warnings from the import. Nothing was written to disk. This is a snapshot: later changes to the file are not picked up. ${RESTART}`);
  return { db, path, stamp, source: { file: name, kind: 'snapshot', readAt, note: `Read once from ${name} and kept in memory. Later changes to the file are not picked up. ${RESTART}` } };
}

/** Turn anything thrown while opening into a sentence for the user. */
function explain(e: unknown, path: string): OpenError {
  if (e instanceof OpenError) return e;
  const name = basename(path) || path;
  const err = e as NodeJS.ErrnoException;
  if (e instanceof GedzipError || e instanceof ImportError) return new OpenError(`${name} could not be used. ${plainSizes(err.message)} ${PICK}`);
  if (err.code === 'EACCES' || err.code === 'EPERM') return new OpenError(`Recordsift is not allowed to read ${name}. On a Mac, allow Claude to reach that folder under System Settings > Privacy & Security > Files and Folders, or move the file somewhere else such as your home folder. On Windows, check that your account can open the file.`);
  if (err.code === 'EBUSY') return new OpenError(`${name} is in use by another program. Close it there and ask again.`);
  if (err.code === 'EISDIR') return new OpenError(`${name} is a folder, not a file. ${PICK}`);
  return new OpenError(`${name} could not be read as a family tree (${err?.message ?? String(e)}). ${PICK}`);
}

/**
 * A handle on the chosen file. Nothing is touched until get() is called. A successful load is kept for the life
 * of the process. A failed one is remembered only while the file stays as it was, so fixing or replacing the
 * file is enough to recover and the next tool call tries again.
 */
export function openTree(rawPath: string | undefined, log: (m: string) => void = (m) => console.error(`[recordsift-mcp] ${m}`)): TreeHandle {
  let loaded: Loaded | null = null;
  let failed: { stamp: string; error: OpenError } | null = null;
  let pending: Promise<Loaded> | null = null;

  let lastLogged = '';
  const attempt = async (): Promise<Loaded> => {
    let path = rawPath ?? '';
    let stamp = 'missing';
    try {
      path = cleanPath(rawPath);
      stamp = stampAt(path);
      // A missing file is cheap to look for again, and it may turn up (a drive reconnected, the app's first run).
      if (failed && failed.stamp === stamp && stamp !== 'missing') throw failed.error;
      failed = null;
      loaded = await load(path, log);
      return loaded;
    } catch (e) {
      const error = explain(e, path);
      failed = { stamp, error };
      // Said once in the log, however many tool calls run into it.
      if (error.message !== lastLogged) log(lastLogged = error.message);
      throw error;
    }
  };

  return {
    get: () => (loaded ? Promise.resolve(loaded) : (pending ??= attempt().finally(() => { pending = null; }))),
    source: () => loaded?.source ?? null,
    staleNote: () => (loaded && loaded.source.kind === 'snapshot' && stampAt(loaded.path) !== loaded.stamp
      ? `${loaded.source.file} has changed on disk (or was moved or deleted) since it was read at ${loaded.source.readAt}. These results come from the earlier copy held in memory. ${RESTART}`
      : null),
  };
}
