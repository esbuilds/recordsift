// Local HTTP API + static UI. Loopback only by default. See docs/ARCHITECTURE.md "Security".
import { createServer as createHttpServer, type ServerResponse, type Server } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { openDb, type Db, DEFAULT_DB_PATH } from '../core/db.ts';
import { apiRoutes, dispatch } from './route.ts';
import type { GeocoderOptions } from '../core/geocode.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const WEB_DIR = join(ROOT, 'dist/web');
const DEMO_FILE = join(ROOT, 'fixtures/demo.ged');

const send = (res: ServerResponse, status: number, body: unknown) => {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(s);
};

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.tsv': 'text/tab-separated-values; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "connect-src 'self'",
  // Map tiles are only requested after the user turns on the optional basemap.
  "img-src 'self' data: https://tile.openstreetmap.org", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
].join('; ');

export interface AppOptions { db?: Db; port?: number; host?: string; dbPath?: string; extraOrigins?: string[]; /** Fetcher, queue and log sink for place lookup. Tests pass fakes here. */ geocoder?: GeocoderOptions }

export function createApp(opts: AppOptions = {}): { server: Server; db: Db; allowPort: (p: number) => void } {
  const dbPath = opts.dbPath ?? process.env.RECORDSIFT_DB ?? DEFAULT_DB_PATH;
  const db = opts.db ?? openDb(dbPath);
  // The route table itself lives in route.ts, shared with the browser build.
  const routes = apiRoutes({
    db,
    geocoder: opts.geocoder,
    demoFile: () => readFileSync(DEMO_FILE),
    storage: () => ({
      databasePath: dbPath,
      explanation: 'All imported data is stored in this one SQLite file on this computer. The app itself uploads nothing. If you connect an AI client to the optional MCP server, the records it reads are sent to that AI provider. Delete a dataset in the app, or delete the file to remove everything.',
      networkFeatures: 'There are two optional network features, both off by default: the OpenStreetMap basemap, and online place lookup, which sends one query you have reviewed to nominatim.openstreetmap.org each time you ask. There is no telemetry.',
    }),
  });
  const allowed = { hosts: new Set<string>(), origins: new Set<string>(opts.extraOrigins ?? []) };
  const allowPort = (p: number) => {
    for (const h of ['127.0.0.1', 'localhost', '[::1]']) { allowed.hosts.add(`${h}:${p}`); allowed.origins.add(`http://${h}:${p}`); }
  };
  if (opts.port) allowPort(opts.port);

  const server = createHttpServer(async (req, res) => {
    try {
      const host = req.headers.host ?? '';
      if (!allowed.hosts.has(host)) return send(res, 403, { error: { code: 'forbidden_host', message: 'Host header not allowed.' } });
      const origin = req.headers.origin;
      if (origin && !allowed.origins.has(origin)) return send(res, 403, { error: { code: 'forbidden_origin', message: 'Origin not allowed.' } });
      const url = new URL(req.url ?? '/', `http://${host}`);

      if (url.pathname.startsWith('/api/')) {
        // A custom header cannot be sent cross-site without a CORS preflight, which this server never approves.
        if (req.headers['x-recordsift-client'] !== '1') return send(res, 403, { error: { code: 'missing_client_header', message: 'Requests must come from the Recordsift UI.' } });
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: { code: 'cross_site', message: 'Cross-site request refused.' } });
        const r = await dispatch(routes, req, url);
        // An unread request body would otherwise be parsed as the next request on this keep-alive socket.
        if (r.close) res.setHeader('connection', 'close');
        return send(res, r.status, r.body);
      }
      if (req.method !== 'GET') return send(res, 405, { error: { code: 'method', message: 'Method not allowed.' } });
      let file = normalize(join(WEB_DIR, decodeURIComponent(url.pathname)));
      if (file !== WEB_DIR && !file.startsWith(WEB_DIR + sep)) return send(res, 403, { error: { code: 'forbidden', message: 'Bad path.' } });
      if (!existsSync(file) || url.pathname === '/' || !extname(file)) file = join(WEB_DIR, 'index.html');
      if (!existsSync(file)) { res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('UI not built. Run: npm run build'); }
      res.writeHead(200, {
        'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP,
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-cache',
      });
      res.end(readFileSync(file));
    } catch (e) {
      if (e instanceof URIError) return send(res, 400, { error: { code: 'invalid', message: 'Malformed URL encoding.' } });
      // Unexpected errors: log the type and message only, never request bodies or personal data.
      console.error(`[recordsift] ${req.method} ${req.url?.split('?')[0]} failed: ${(e as Error).name}: ${(e as Error).message}`);
      send(res, 500, { error: { code: 'internal', message: 'Unexpected error. Details were written to the server console.' } });
    }
  });
  return { server, db, allowPort };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 5317);
  const host = process.env.HOST ?? '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) console.error(`[recordsift] WARNING: binding to ${host} exposes your family data beyond this computer.`);
  const extraOrigins = process.env.RECORDSIFT_DEV_ORIGIN ? [process.env.RECORDSIFT_DEV_ORIGIN] : [];
  const { server } = createApp({ port, extraOrigins });
  server.listen(port, host, () => {
    console.log(`Recordsift running at http://127.0.0.1:${port}`);
    console.log(`Data file: ${process.env.RECORDSIFT_DB ?? DEFAULT_DB_PATH}`);
  });
}
