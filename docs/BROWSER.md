# Recordsift in the browser

Recordsift can run with nothing installed. The browser build is a folder of static files. A person opens the page, picks a GEDCOM file, and the file is read, parsed, stored and queried inside that browser tab. There is no API server, so there is nowhere for the file to be uploaded to.

This document covers how the build works, what it stores, how it is hosted, and what was measured. The public copy is meant to be served from GitHub Pages at https://esbuilds.github.io/recordsift/, which is a project sub-folder (`/recordsift/`).

## Builds

| Command | Output | What it is |
| --- | --- | --- |
| `npm run build` | `dist/web` | UI for the local Node server. Unchanged: it calls `/api` over HTTP. |
| `npm run build:browser` | `dist/browser` | No server. Opens on the "Find the weak spots in your family tree file" screen. |
| `npm run build:demo` | `dist/demo` | The browser build, opening on the synthetic demo family with a "Demo data" label and a "Check your own GEDCOM (stays in this browser)" action. |

To look at a build on this computer: `npm run preview:demo`, then open `http://127.0.0.1:5318`. (`node web/demo/serve.ts dist/browser` serves the other one.) During development, `npx vite --mode demo` runs the same thing with hot reload.

## How it works

One code path, two hosts.

```
components -> api() in web/src/api.ts
   server build:   fetch('/api/...')            -> src/server/http.ts -> route table -> src/core -> node:sqlite
   browser build:  web/src/local/client.ts      -> Web Worker         -> route table -> src/core -> SQLite WebAssembly
```

- `src/server/route.ts` holds the route table (`apiRoutes`) and the dispatcher (`dispatch`) that maps errors to statuses. It imports no Node-only module. `http.ts` keeps what only a network server needs: Host and Origin checks, the client header, static files, response headers.
- `web/src/local/backend.ts` calls that same route table with a request-like object. Endpoints are not re-implemented. `checkupRoutes(db)` is included through `apiRoutes`, so the checkup endpoints work in the browser as soon as they exist.
- `web/src/local/sqlite.ts` wraps the official SQLite WebAssembly build (`@sqlite.org/sqlite-wasm`) in the part of `DatabaseSync` that `src/core` uses: `prepare().get/all/run` and `exec`. The schema comes from `initSchema` in `src/core/db.ts`.
- `src/core/db.ts` imports `node:sqlite`, `node:fs` and `node:path` for the server's file database. In the browser builds Vite points those three imports at `web/src/local/node-stubs.ts`. The browser never calls `openDb`.
- `src/core/gedcom.ts` no longer uses `node:crypto`. It has a synchronous SHA-256 in plain TypeScript (Web Crypto is async only). The same file gets the same dataset id, place ids and record ids in both hosts.
- `web/src/api.ts` picks the transport from a build-time constant. Components did not change. In the server build the worker code is removed entirely: `dist/web` contains no worker and no WebAssembly.

`tests/browser.test.ts` runs the browser stack under Node and compares it with `node:sqlite`, request by request: every fixture's import summary, and for the demo family every person, graph, timeline, evidence, coverage, relationship, research and place response.

## What stays on the device

Everything. Specifically:

- The page requests its own static files (HTML, JS, CSS, fonts, one `.wasm` file) and nothing else.
- The chosen file goes from the file picker to the worker by `postMessage`. No request carries it.
- The built page includes a Content-Security-Policy `<meta>` tag with `connect-src 'self'`. If a bug or a dependency ever tried to send data to another origin, the browser would refuse.
- No analytics, no error reporting, no fonts or scripts from other origins.
- The one optional network feature is the OpenStreetMap basemap. It is off until switched on, and then requests image tiles (zoom, x, y) from `tile.openstreetmap.org`.
- Online place lookup is not in the browser build. That feature sends a place query through the desktop app's server, and there is no server here. The map shows one line saying so, and coordinates can still be entered by hand. The settings endpoint refuses to switch lookup on, and the lookup fetcher is replaced with one that always fails.

The Playwright run (`npm run test:browser`) records every request the browser context makes, from the page and from the worker, and requires each one to be a GET with no body for a file that exists in `dist/demo`. It then turns on the basemap and requires every new request to be a tile address on `tile.openstreetmap.org`.

The static host itself sees what any web server sees when a page loads: IP address, user agent, and which static files were fetched. It never sees a GEDCOM file or anything derived from one.

## Storage

Default: memory. The database lives in the worker's memory and is gone when the tab closes or reloads. The bar says "Cleared when this tab closes".

Opt-in: "Keep in this browser". This writes the database as one ordinary SQLite file, `recordsift.sqlite`, into the origin private file system (OPFS): storage that belongs to this site's origin in this browser and is not synced. On GitHub Pages the origin is the whole `esbuilds.github.io` address, shared with any other project page published under that account (see docs/DEPLOY.md). After opting in, every change (import, delete, coordinates) rewrites that file before the page hears that the change succeeded. On the next visit the file is loaded back into memory. The bar shows "Kept in this browser" and the size.

"Delete saved copy" removes the file. The data stays in the open tab until it closes.

Details worth knowing:

- The saved copy exists only if the person asked for it. Its existence is the setting; there is no separate flag.
- If a saved copy cannot be read, it is not loaded and not overwritten. The bar says so, and the only action offered is to delete it.
- A browser can clear site storage when the disk is nearly full. Opting in also calls `navigator.storage.persist()` to ask it not to. Firefox shows a permission prompt for this.
- Where the browser refuses storage (some private windows), the button is disabled with an explanation, and everything else works.
- Two tabs with a kept copy do not merge: the last one to change something writes the file.
- The app also keeps four small settings in `localStorage`, as the server build does: theme, the privacy level, the graph layout and the basemap switch. None of them holds anything from a tree. The server build also remembers the id of the last dataset viewed (`ds_` plus 12 hex characters of the file's hash); the browser builds do not.
- On a shared computer, do not use "Keep in this browser". The button's description says this.

## Hosting

Any static file host works: the output is plain files with relative paths, so it also works from a sub-folder (for example a project page). Requirements:

- HTTPS (or `localhost`). OPFS and `crypto.randomUUID` need a secure context.
- `.wasm` served as `application/wasm`. Every mainstream static host does this.
- No server-side code, no rewrites. View state is in the query string of `index.html`.

### Headers

None are required for the app to work.

COOP and COEP are not needed. SQLite's own OPFS file system needs `SharedArrayBuffer`, which needs cross-origin isolation (`Cross-Origin-Opener-Policy: same-origin` plus `Cross-Origin-Embedder-Policy: require-corp`). Recordsift does not use that file system. It keeps the database in memory and saves a snapshot through the worker's synchronous file handle, which works without isolation. Do not add `Cross-Origin-Embedder-Policy: require-corp`: it would block the opt-in OpenStreetMap tiles, which are not served with a matching `Cross-Origin-Resource-Policy` header.

Recommended where the host allows response headers (the page already carries the policy as a `<meta>` tag for hosts that do not, such as GitHub Pages):

```
/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: geolocation=(), camera=(), microphone=()
/index.html
  Cache-Control: no-cache
/assets/*
  Cache-Control: public, max-age=31536000, immutable
```

That is the `_headers` format used by Netlify and Cloudflare Pages. `frame-ancestors` only works as a response header, which is the one thing the `<meta>` tag cannot do. `'wasm-unsafe-eval'` allows compiling WebAssembly and nothing else; there is no `'unsafe-eval'`.

Choose a host that does not inject its own scripts or analytics into pages. If one tried, the policy above would block the script, but "nothing uploaded" should not depend on that.

### Before going public

- Read the demo in a real Safari and a real Firefox (see "Browser support").
- The page says "nothing uploaded", so it should not sit behind a proxy or CDN feature that rewrites HTML. GitHub Pages serves the files as built.
- GitHub Pages cannot set response headers, so the policy there is the `<meta>` tag only and `frame-ancestors` does not apply (see "Headers").
- `dist/demo` is not committed. Build it from a tagged commit.

## Browser support

Needs module workers, WebAssembly and (for "Keep in this browser") OPFS with synchronous access handles in workers: Chrome and Edge 102 or later, Safari 15.2 or later, Firefox 114 or later.

Tested here: Chromium (full Playwright run) and Playwright's WebKit (boot, import by file picker, search; its test profile refuses storage, so the keep button was correctly disabled). Not tested: Firefox, and Safari on a real device.

## Limits

- Everything is in memory, so very large trees are bounded by the tab's memory. The import limit is 50 MB, the same as the server's default.
- A kept copy is rewritten in full on every change. That is quick for typical trees (a 30-person demo is about 250 KB) and grows with the tree.
- No place lookup (see above), and no MCP server. Connecting an AI client needs the Claude Desktop extension (`docs/CLAUDE-DESKTOP.md`) or the MCP server run from a checkout.

## Measurements

Apple silicon laptop, Chromium via Playwright, local static server, 2026-12-09. Timings varied between runs; the ranges cover the runs made (two or three each). The sizes below are from that date and were not measured again after later changes.

| What | Result |
| --- | --- |
| Demo, cold load to rendered graph (includes starting SQLite and importing the demo family) | 435 to 732 ms |
| Requests on first load | 14, all same-origin GETs |
| 20,000-person synthetic file (3.3 MB): file picker to review screen | 365 to 571 ms |
| Same file: confirm to usable app (commit plus name index) | 2.4 to 3.0 s |
| First search after import | 19 to 236 ms |

Size of `dist/demo` (bytes, then gzip -9):

| File | Bytes | Gzip |
| --- | ---: | ---: |
| `index.html` | 1,188 | 540 |
| `assets/index-*.js` (app) | 740,493 | 225,329 |
| `assets/index-*.css` | 65,845 | 16,968 |
| `assets/worker-*.js` (core, routes, zod, SQLite glue) | 415,372 | 125,473 |
| `assets/sqlite3-*.wasm` | 879,084 | 406,604 |
| `assets/Trash.es-*.js` (shared icons chunk) | 14,414 | 4,933 |
| `assets/LocalBar-*.js` and `.css` | 6,459 | 2,573 |
| `assets/api-*.js`, `assets/client-*.js` | 4,016 | 2,296 |
| Loaded on first visit, excluding fonts | 2,126,871 | 784,716 |
| Fonts (11 `.woff2` files in the folder, 3 loaded for Latin text) | 146,868 | already compressed |
| `sqlite3-worker1-*.js`, `sqlite3-opfs-async-proxy-*.js` (emitted by the SQLite package, never requested) | 248,266 | 74,430 |
| Whole folder | 2,512 KiB on disk, 24 files | |

For comparison, the server build's UI is 755,081 bytes of JS (229,329 gzip) and 65,911 bytes of CSS. The browser build adds about 1.3 MB uncompressed (about 535 KB gzip), nearly all of it SQLite.

## Tests

- `npm test` includes `tests/browser.test.ts` (8 tests): SHA-256 against `node:crypto`, parity of the WebAssembly stack with `node:sqlite`, refusal of place lookup, and the saved-copy round trip, including opening the saved file with `node:sqlite`.
- `npm run build:demo && npm run test:browser` runs `web/demo/e2e/demo.spec.ts` against `dist/demo` (6 tests): demo opens labelled and preloaded; import by file picker, search, person, graph, timeline; same dataset id as the server; place lookup hidden and tiles only after opt-in; memory by default, keep, restore, delete; and the 20,000-person import (skipped unless `npm run gen:large -- 20000` has been run). Set `E2E_PORT` as usual; this run uses that port plus 1100 (6499 by default).

## Dependency

`@sqlite.org/sqlite-wasm` 3.54.1-build1, Apache-2.0, published by the SQLite project's own WebAssembly maintainers, no dependencies of its own. It is the official build, which is why it was chosen over sql.js or wa-sqlite. Version 3.55.0-build1 was published on the day this work was done; the previous release was pinned instead so that a release a few hours old is not the first thing to ship.
