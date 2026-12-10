// The API without a server: the same route table the Node server uses (src/server/route.ts), called with a
// request-like object. Used by the browser worker and by tests/browser.test.ts under Node.
import { apiRoutes, dispatch, type ApiContext, type ApiResult, type RouteRequest } from '../../../src/server/route.ts';
import { initSchema, type Db } from '../../../src/core/db.ts';

export interface LocalRequest { method: string; path: string; headers?: Record<string, string>; body?: Uint8Array | string | null }
export type Backend = (r: LocalRequest) => Promise<ApiResult>;

const encoder = new TextEncoder();

export function createBackend(db: Db, host: Pick<ApiContext, 'demoFile' | 'storage'>): Backend {
  initSchema(db);
  const routes = apiRoutes({
    db,
    ...host,
    // Place lookup goes through the desktop app's server. Here it cannot be switched on, and if anything
    // reached the fetcher anyway it would fail instead of sending a request.
    placeLookup: false,
    geocoder: { fetcher: () => Promise.reject(new Error('The browser build makes no network requests.')), log: () => {} },
  });
  return (r) => {
    const bytes = typeof r.body === 'string' ? encoder.encode(r.body) : r.body ?? new Uint8Array(0);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers ?? {})) headers[k.toLowerCase()] = v;
    headers['content-length'] = String(bytes.length);
    const req: RouteRequest = { method: r.method, headers, async *[Symbol.asyncIterator]() { if (bytes.length) yield bytes; } };
    return dispatch(routes, req, new URL(r.path, 'http://recordsift.invalid'), 'browser console');
  };
}
