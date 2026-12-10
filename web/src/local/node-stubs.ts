// Stand-in for node:sqlite, node:fs and node:path in the browser build (aliased in vite.config.ts).
// src/core/db.ts imports them for the Node server's file-backed database. The browser build never calls
// openDb: it hands the core a WebAssembly database through web/src/local/sqlite.ts instead. The only call
// that runs at module load is resolve(), for a default path that is never used here.
const nodeOnly = (what: string) => (): never => { throw new Error(`${what} is not available in the browser build.`); };

export class DatabaseSync { constructor() { nodeOnly('node:sqlite')(); } }
export const chmodSync = nodeOnly('chmodSync');
export const existsSync = () => false;
export const mkdirSync = nodeOnly('mkdirSync');
export const dirname = (p: string) => p;
export const resolve = (...parts: (string | undefined)[]) => parts.filter(Boolean).join('/');
