// Gives src/core the part of node:sqlite's DatabaseSync it uses (prepare().get/all/run and exec), backed by
// the official SQLite WebAssembly build. The domain code is shared with the Node server, not forked:
// tests/browser.test.ts runs the same requests through both databases and compares the answers.
import type { Database, PreparedStatement, Sqlite3Static, BindingSpec } from '@sqlite.org/sqlite-wasm';
import type { Db } from '../../../src/core/db.ts';

const MAX_CACHED = 400;

const named = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer) && !Array.isArray(v);

export function wrapDb(sqlite3: Sqlite3Static, raw: Database): Db {
  // The core prepares the same few dozen statements over and over (often inside loops), so compiled
  // statements are kept by their SQL text. Every call binds, steps to completion and resets before it
  // returns, so one statement object is never in use twice.
  const cache = new Map<string, PreparedStatement>();
  const compiled = (sql: string) => {
    let s = cache.get(sql);
    if (s) return s;
    s = raw.prepare(sql);
    if (cache.size >= MAX_CACHED) {
      const oldest = cache.keys().next().value!;
      cache.get(oldest)!.finalize();
      cache.delete(oldest);
    }
    cache.set(sql, s);
    return s;
  };
  const use = <T>(sql: string, params: unknown[], fn: (s: PreparedStatement) => T): T => {
    const s = compiled(sql);
    try {
      if (params.length) s.bind((params.length === 1 && named(params[0]) ? params[0] : params.map((p) => (p === undefined ? null : p))) as BindingSpec);
      return fn(s);
    } finally {
      s.reset(true);
    }
  };
  const db = {
    exec(sql: string) { raw.exec(sql); },
    prepare(sql: string) {
      compiled(sql); // node:sqlite reports syntax errors at prepare time; so does this
      return {
        get: (...params: unknown[]) => use(sql, params, (s) => (s.step() ? s.get({}) : undefined)),
        all: (...params: unknown[]) => use(sql, params, (s) => { const rows: unknown[] = []; while (s.step()) rows.push(s.get({})); return rows; }),
        run: (...params: unknown[]) => use(sql, params, (s) => {
          while (s.step()) { /* run to completion */ }
          return { changes: raw.changes(), lastInsertRowid: Number(sqlite3.capi.sqlite3_last_insert_rowid(raw)) };
        }),
      };
    },
    close() {
      for (const s of cache.values()) s.finalize();
      cache.clear();
      raw.close();
    },
  };
  return db as unknown as Db;
}

/** A new empty in-memory database. */
export const memoryDb = (sqlite3: Sqlite3Static): Database => new sqlite3.oo1.DB(':memory:', 'c');

/** The whole database as the bytes of an ordinary SQLite file. */
export const exportDb = (sqlite3: Sqlite3Static, raw: Database): Uint8Array => sqlite3.capi.sqlite3_js_db_export(raw);

/** Opens an in-memory database from the bytes of a SQLite file. Throws if the bytes are not a usable database. */
export function importDb(sqlite3: Sqlite3Static, bytes: Uint8Array): Database {
  const raw = memoryDb(sqlite3);
  try {
    const p = sqlite3.wasm.allocFromTypedArray(bytes);
    // SQLite takes ownership of the buffer (FREEONCLOSE) and may grow it (RESIZEABLE).
    const rc = sqlite3.capi.sqlite3_deserialize(raw, 'main', p, bytes.length, bytes.length, sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE);
    raw.checkRc(rc);
    const ok = raw.selectValue('PRAGMA quick_check');
    if (ok !== 'ok') throw new Error('The saved copy failed its integrity check.');
    return raw;
  } catch (e) {
    raw.close();
    throw e;
  }
}
