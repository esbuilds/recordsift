// Browser build only. Runs the whole backend (parser, services, rules, SQLite) inside a Web Worker, so the
// file a person chooses is read and checked on their own device. This file makes no network requests.
// The page talks to it through web/src/local/client.ts with the same paths the HTTP API uses.
import sqlite3InitModule, { type Database, type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import demoGed from '../../../fixtures/demo.ged?raw';
import { createBackend, type Backend, type LocalRequest } from './backend.ts';
import { exportDb, importDb, memoryDb, wrapDb } from './sqlite.ts';
import type { ApiResult } from '../../../src/server/route.ts';

export interface StorageState {
  /** False where the browser refuses site storage, for example some private windows. */
  supported: boolean;
  /** True while a saved copy exists in this browser. It exists only after the person asks for it. */
  kept: boolean;
  savedBytes: number | null;
  /** Set when a saved copy exists but could not be opened. It is left in place until the person deletes it. */
  problem: string | null;
}
export type ToWorker = { type: 'init'; mode: 'browser' | 'demo' } | { type: 'call'; id: number; request: LocalRequest };
export type FromWorker = { type: 'result'; id: number; result: ApiResult };

// The saved copy is one ordinary SQLite file in the origin private file system: storage that belongs to
// this site in this browser, invisible to other sites and never synced or sent anywhere.
const SAVED_FILE = 'recordsift.sqlite';

interface SyncHandle { truncate(n: number): void; write(b: Uint8Array, o: { at: number }): number; flush(): void; close(): void }
type Dir = FileSystemDirectoryHandle;

const scope = self as unknown as { onmessage: ((e: MessageEvent<ToWorker>) => void) | null; postMessage(m: FromWorker): void };
const notFound = (e: unknown) => (e as { name?: string })?.name === 'NotFoundError';

let sqlite3: Sqlite3Static;
let raw: Database;
let backend: Backend;
let dir: Dir | null = null;
const state: StorageState = { supported: false, kept: false, savedBytes: null, problem: null };

async function readSaved(): Promise<Uint8Array | null> {
  try {
    const file = await (await dir!.getFileHandle(SAVED_FILE)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch (e) { if (notFound(e)) return null; throw e; }
}

async function writeSaved() {
  const bytes = exportDb(sqlite3, raw);
  const handle = await dir!.getFileHandle(SAVED_FILE, { create: true });
  const access = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();
  try { access.truncate(0); access.write(bytes, { at: 0 }); access.flush(); } finally { access.close(); }
  state.kept = true; state.savedBytes = bytes.length; state.problem = null;
}

async function removeSaved() {
  try { await dir!.removeEntry(SAVED_FILE); } catch (e) { if (!notFound(e)) throw e; }
  state.kept = false; state.savedBytes = null; state.problem = null;
}

function open(db: Database) {
  raw = db;
  backend = createBackend(wrapDb(sqlite3, raw), {
    demoFile: () => new TextEncoder().encode(demoGed),
    storage: () => ({
      databasePath: state.kept ? `This browser's private storage for this site (file ${SAVED_FILE})` : 'Memory of this browser tab',
      explanation: 'This version of Recordsift runs entirely in your browser. The file you choose is read and checked on this device. It is not uploaded, and there is no server that could receive it. Unless you choose "Keep in this browser", your data lives only in this tab and is gone when you close or reload it. A kept copy stays in this browser, for this site only, until you delete it.',
      networkFeatures: 'There is one optional network feature, off until you turn it on: the OpenStreetMap basemap, which requests map tiles from tile.openstreetmap.org (the tile server sees your IP address and the address of this site). Online place lookup is not part of the browser version. There is no telemetry.',
    }),
  });
}

async function init(mode: 'browser' | 'demo') {
  sqlite3 = await sqlite3InitModule();
  try {
    dir = await navigator.storage.getDirectory();
    state.supported = true;
  } catch { dir = null; }
  let restored: Database | null = null;
  if (dir) {
    try {
      const saved = await readSaved();
      if (saved) {
        state.kept = true; state.savedBytes = saved.length;
        restored = importDb(sqlite3, saved);
      }
    } catch (e) {
      console.error(`[recordsift] saved copy not loaded: ${(e as Error).name}`);
      state.problem = 'The copy saved in this browser could not be read, so it was not loaded. It has not been changed. Delete it to start again.';
    }
  }
  open(restored ?? memoryDb(sqlite3));
  // The demo site opens with the synthetic family already loaded, unless a kept copy was restored.
  if (mode === 'demo' && !restored) {
    const preview = await backend({ method: 'POST', path: '/api/demo/preview' });
    await backend({ method: 'POST', path: '/api/import/commit', body: JSON.stringify({ previewId: (preview.body as { previewId: string }).previewId }) });
  }
}

/** Endpoints that exist only in the browser build: the saved copy and its controls. */
async function localRoute(r: LocalRequest): Promise<ApiResult> {
  try {
    if (r.method === 'PUT') {
      const want = (JSON.parse(String(r.body ?? '{}')) as { keep?: unknown }).keep;
      if (typeof want !== 'boolean') return { status: 400, body: { error: { code: 'invalid', message: 'keep must be true or false.' } } };
      if (!dir) return { status: 400, body: { error: { code: 'unsupported', message: 'This browser does not allow saved storage here (for example in a private window).' } } };
      // Keeping while an unreadable copy exists would overwrite it without the person having asked to delete it.
      if (want && state.problem) return { status: 409, body: { error: { code: 'conflict', message: 'Delete the unreadable saved copy first.' } } };
      await (want ? writeSaved() : removeSaved());
    } else if (r.method !== 'GET') return { status: 404, body: { error: { code: 'not_found', message: 'No such endpoint.' } } };
    return { status: 200, body: { ...state } };
  } catch (e) {
    console.error(`[recordsift] storage ${r.method} failed: ${(e as Error).name}`);
    const full = (e as { name?: string })?.name === 'QuotaExceededError';
    return { status: 500, body: { error: { code: 'storage', message: full ? 'This browser has no room left to keep a copy.' : 'The copy could not be saved in this browser.' } } };
  }
}

async function handle(r: LocalRequest): Promise<ApiResult> {
  if (r.path === '/local/storage') return localRoute(r);
  const result = await backend(r);
  // Keep the saved copy in step with every change, before the page hears that the change succeeded.
  if (state.kept && !state.problem && result.status === 200 && r.method !== 'GET' && !r.path.endsWith('/preview')) {
    try { await writeSaved(); } catch (e) {
      console.error(`[recordsift] saved copy not updated: ${(e as Error).name}`);
      return { status: 500, body: { error: { code: 'storage', message: 'The change was made in this tab, but the copy kept in this browser could not be updated.' } } };
    }
  }
  return result;
}

let ready: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();
scope.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'init') { ready ??= init(msg.mode); return; }
  // One request at a time, in arrival order: a save must finish before the next change starts.
  queue = queue.then(async () => {
    let result: ApiResult;
    try {
      if (!ready) throw new Error('not initialised');
      await ready;
      result = await handle(msg.request);
    } catch (err) {
      console.error(`[recordsift] worker failed: ${(err as Error).name}: ${(err as Error).message}`);
      result = { status: 500, body: { error: { code: 'internal', message: 'The in-browser database could not start. Reload the page, or try a current version of Chrome, Edge, Firefox or Safari.' } } };
    }
    scope.postMessage({ type: 'result', id: msg.id, result });
  });
};
