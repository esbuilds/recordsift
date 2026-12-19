// Minimal static file server for looking at a browser build on this computer, and for its Playwright tests.
// Usage: node web/demo/serve.ts dist/demo [port] [base]. Loopback only. It serves files and nothing else: there
// is no API here, which is the point of the browser build. Any static host does the same job (docs/BROWSER.md).
//
// The optional base mounts the folder under a sub-path, the way GitHub Pages serves a project site:
//   node web/demo/serve.ts dist/site 5318 /recordsift/     ->  http://127.0.0.1:5318/recordsift/
// It answers the way Pages does: a folder address gets its index.html, a folder address without the closing
// slash is redirected to the one with it, and anything else that is not a file is a 404. There is no fallback
// to index.html, so a path that would break on Pages breaks here too.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';

const dir = resolve(process.argv[2] ?? 'dist/demo');
const port = Number(process.argv[3] ?? process.env.PORT ?? 5318);
const base = ['', ...(process.argv[4] ?? '').split('/').filter(Boolean), ''].join('/') || '/';
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.tsv': 'text/tab-separated-values; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2',
};

createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET, HEAD' }); return void res.end(); }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    const redirect = (to: string) => { res.writeHead(301, { location: encodeURI(to) + url.search }); res.end(); };
    if (path + '/' === base) return redirect(base);
    if (!path.startsWith(base)) throw new Error('outside the mounted folder');
    let file = normalize(join(dir, path.slice(base.length)));
    if (file !== dir && !file.startsWith(dir + sep)) { res.writeHead(403); return void res.end(); }
    if (path.endsWith('/')) file = join(file, 'index.html');
    else if ((await stat(file)).isDirectory()) return redirect(path + '/');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found. Build first: npm run build:demo');
  }
}).listen(port, '127.0.0.1', () => console.log(`Serving ${dir} at http://127.0.0.1:${port}${base}`));
