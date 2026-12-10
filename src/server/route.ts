// Shared route contract, the API route table, and its dispatcher. Nothing here imports a Node-only module,
// so the same table serves the Node HTTP server (http.ts) and the browser worker (web/src/local/worker.ts).
// Feature modules export Route[] arrays (see routes/checkup.ts) that apiRoutes includes.
import { z } from 'zod';
import { commitImport, listDatasets, deleteDataset, type Db } from '../core/db.ts';
import { parseGedcom, ImportError, LIMITS } from '../core/gedcom.ts';
import * as S from '../core/service.ts';
import { findResearchGaps, RULES } from '../core/rules.ts';
import { gedcomFileAdapter } from '../core/adapter.ts';
import { createGeocoder, getSettings, setSettings, GeocodeError, LIMITS as GEO_LIMITS, type GeocoderOptions } from '../core/geocode.ts';
import { checkupRoutes } from './routes/checkup.ts';
import { purgeDeletedDatasets } from '../core/checkup.ts';
import type { ParsedDataset } from '../shared/types.ts';

export class HttpError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

/** The part of a request the handlers read. Node's IncomingMessage satisfies it; the browser worker builds one from a message. */
export interface RouteRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>;
}

export type Route = [method: string, path: RegExp, handler: (req: RouteRequest, url: URL, m: RegExpExecArray) => Promise<unknown> | unknown];

export async function readBody(req: RouteRequest, limit: number): Promise<Uint8Array> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) throw new HttpError(413, `Upload is larger than the ${limit}-byte limit.`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, `Upload is larger than the ${limit}-byte limit.`);
    chunks.push(c);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
export const json = async (req: RouteRequest) => {
  try { return JSON.parse(new TextDecoder().decode(await readBody(req, 64 * 1024)) || '{}'); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Body is not valid JSON.'); }
};

const PEDIGREES = ['birth', 'adopted', 'foster', 'step', 'sealing', 'other', 'unspecified'] as const;
const GEO_STATUS = { disabled: 403, invalid: 400, not_found: 404, busy: 429, provider: 502, forbidden_host: 400 } as const;

const csv = (v: string | null) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 50) : []);
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const id = z.string().min(1).max(200);

/** Everything the route table needs from its host. */
export interface ApiContext {
  db: Db;
  /** Shown in the import dialog under "Where your data lives". */
  storage: () => { databasePath: string; explanation: string; networkFeatures: string };
  /** Bytes of the synthetic demo GEDCOM (fixtures/demo.ged). */
  demoFile: () => Uint8Array | Promise<Uint8Array>;
  /** Fetcher, queue and log sink for place lookup. */
  geocoder?: GeocoderOptions;
  /** False where there is no server to make the lookup request (the browser build): lookup cannot be turned on. */
  placeLookup?: boolean;
}

export function apiRoutes(ctx: ApiContext): Route[] {
  const { db } = ctx;
  const geocoder = createGeocoder(db, ctx.geocoder);
  const pick = { placeId: id, query: z.string().max(GEO_LIMITS.maxQueryChars * 2), osmType: z.enum(['node', 'way', 'relation']), osmId: z.number().int().positive() };
  const previews = new Map<string, { parsed: ParsedDataset; expires: number; kind: 'import' | 'demo' }>();

  const routes: Route[] = [
    ...checkupRoutes(db),
    ['GET', /^\/api\/storage$/, () => ({ ...ctx.storage(), limits: { maxImportBytes: LIMITS.maxBytes } })],
    ['GET', /^\/api\/datasets$/, () => listDatasets(db).map(({ summary, ...d }) => ({ ...d, stats: summary.stats, warningCounts: summary.warningCounts }))],
    ['GET', /^\/api\/datasets\/([^/]+)$/, (_q, _u, m) => S.datasetOverview(db, decodeURIComponent(m[1]))],
    ['DELETE', /^\/api\/datasets\/([^/]+)$/, async (req, _u, m) => {
      const dsId = decodeURIComponent(m[1]);
      const body = z.object({ confirmName: z.string() }).parse(await json(req));
      const info = S.datasetInfo(db, dsId);
      if (body.confirmName !== info.name) throw new HttpError(400, 'Confirmation text does not match the tree name.');
      const deleted = deleteDataset(db, dsId);
      purgeDeletedDatasets(db); // review marks are stored apart from imported data; remove the deleted dataset's marks now
      return { deleted };
    }],
    ['POST', /^\/api\/import\/preview$/, async (req) => {
      const buf = await readBody(req, LIMITS.maxBytes);
      const fileName = z.string().max(255).catch('upload.ged').parse(decodeURIComponent(String(req.headers['x-file-name'] ?? 'upload.ged')));
      if (!buf.length) throw new HttpError(400, 'The file is empty.');
      const parsed = await gedcomFileAdapter.load({ bytes: buf, fileName });
      return stash(parsed, 'import');
    }],
    ['POST', /^\/api\/demo\/preview$/, async () => stash(parseGedcom(await ctx.demoFile(), 'demo.ged', 'demo'), 'demo')],
    ['POST', /^\/api\/import\/commit$/, async (req) => {
      const body = z.object({ previewId: z.string().uuid(), name: z.string().trim().min(1).max(120).optional() }).parse(await json(req));
      const p = previews.get(body.previewId);
      if (!p || p.expires < Date.now()) throw new HttpError(404, 'That preview has expired. Choose the file again.');
      previews.delete(body.previewId);
      const dsId = p.kind === 'demo' ? 'demo' : `ds_${p.parsed.summary.sha256.slice(0, 12)}`;
      const name = p.kind === 'demo' ? 'Demo data (synthetic family)' : body.name ?? p.parsed.summary.fileName;
      const info = commitImport(db, p.parsed, { id: dsId, name, kind: p.kind });
      S.indexNameCodes(db, info.id); // precompute similar-spelling codes so the first search is fast
      const { summary, ...rest } = info;
      return { ...rest, stats: summary.stats };
    }],
    ['GET', /^\/api\/search$/, (_r, u) => {
      const q = z.object({
        dataset: id, q: z.string().max(200).optional(), birthYear: int(-5000, 3000).optional(), tolerance: int(0, 100).optional(),
        place: z.string().max(200).optional(), includeUnknown: z.enum(['0', '1']).optional(), phonetic: z.enum(['0', '1']).optional(), limit: int(1, S.BOUNDS.maxResults).optional(),
      }).parse(Object.fromEntries(u.searchParams));
      return S.searchPeople(db, { datasetId: q.dataset, query: q.q, birthYear: q.birthYear, tolerance: q.tolerance, place: q.place || undefined, includeUnknownBirth: q.includeUnknown === '1', phonetic: q.phonetic === '1', limit: q.limit });
    }],
    ['GET', /^\/api\/person\/([^/]+)$/, (_r, _u, m) => S.getPerson(db, decodeURIComponent(m[1]))],
    ['GET', /^\/api\/graph$/, (_r, u) => {
      const q = z.object({ focus: id, up: int(0, S.BOUNDS.maxGraphDepth).optional(), down: int(0, S.BOUNDS.maxGraphDepth).optional() }).parse(Object.fromEntries(u.searchParams));
      const pedigrees = z.array(z.enum(PEDIGREES)).parse(csv(u.searchParams.get('pedigrees')));
      return S.graphNeighborhood(db, { focusId: q.focus, up: q.up, down: q.down, expand: csv(u.searchParams.get('expand')), pedigrees });
    }],
    ['GET', /^\/api\/timeline$/, (_r, u) => {
      const q = z.object({ person: id, relatives: z.enum(['0', '1']).optional() }).parse(Object.fromEntries(u.searchParams));
      return S.getTimeline(db, q.person, { relatives: q.relatives === '1', extraPersonIds: csv(u.searchParams.get('compare')) });
    }],
    ['GET', /^\/api\/evidence$/, (_r, u) => {
      const q = z.object({ person: id.optional(), event: id.optional(), source: id.optional() }).parse(Object.fromEntries(u.searchParams));
      return S.getEvidence(db, { personId: q.person, eventId: q.event, sourceId: q.source });
    }],
    ['GET', /^\/api\/relationship$/, (_r, u) => {
      const q = z.object({ a: id, b: id }).parse(Object.fromEntries(u.searchParams));
      return S.findRelationship(db, q.a, q.b);
    }],
    ['GET', /^\/api\/research$/, (_r, u) => {
      const q = z.object({ dataset: id, root: id.optional(), depth: int(1, 12).optional(), limit: int(1, S.BOUNDS.maxFindings).optional() }).parse(Object.fromEntries(u.searchParams));
      const rules = z.array(z.enum(Object.keys(RULES) as [keyof typeof RULES])).parse(csv(u.searchParams.get('rules')));
      return findResearchGaps(db, { datasetId: q.dataset, rootId: q.root, depth: q.depth, rules, limit: q.limit });
    }],
    ['GET', /^\/api\/coverage$/, (_r, u) => {
      const q = z.object({ root: id, depth: int(1, 10).optional() }).parse(Object.fromEntries(u.searchParams));
      return S.coverage(db, q.root, q.depth);
    }],
    ['GET', /^\/api\/places$/, (_r, u) => S.listPlaces(db, id.parse(u.searchParams.get('dataset')))],
    ['PUT', /^\/api\/places\/([^/]+)$/, async (req, _u, m) => {
      const body = z.union([
        z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), basis: z.string().trim().min(3).max(500) }),
        z.object({ clear: z.literal(true) }),
      ]).parse(await json(req));
      return S.setPlaceCoordinates(db, decodeURIComponent(m[1]), 'clear' in body ? null : body);
    }],
    // Place lookup. Off by default; see docs/GEOCODING.md. Only /lookup can cause an outbound request.
    ['GET', /^\/api\/settings$/, () => getSettings(db)],
    ['PUT', /^\/api\/settings$/, async (req) => {
      const body = z.object({ geocodingEnabled: z.boolean() }).strict().parse(await json(req));
      if (body.geocodingEnabled && ctx.placeLookup === false) throw new HttpError(403, 'Online place lookup needs the desktop app. In the browser version, enter coordinates by hand.');
      return setSettings(db, body);
    }],
    ['POST', /^\/api\/geocode\/lookup$/, async (req) => {
      const body = z.object({ placeId: pick.placeId, query: pick.query }).parse(await json(req));
      return geocoder.lookup(body.placeId, body.query);
    }],
    ['POST', /^\/api\/geocode\/accept$/, async (req) => geocoder.accept(z.object({ ...pick, acknowledgeMismatch: z.boolean().optional() }).parse(await json(req)))],
    ['POST', /^\/api\/geocode\/reject$/, async (req) => geocoder.reject(z.object(pick).parse(await json(req)))],
    ['POST', /^\/api\/geocode\/restore-rejected$/, async (req) => geocoder.restoreRejected(z.object({ placeId: id }).parse(await json(req)).placeId)],
    ['POST', /^\/api\/geocode\/undo$/, async (req) => geocoder.undo(z.object({ placeId: id }).parse(await json(req)).placeId)],
    ['GET', /^\/api\/geocode\/decisions$/, (_r, u) => geocoder.decisions(id.parse(u.searchParams.get('place')))],
    ['DELETE', /^\/api\/geocode\/cache$/, () => geocoder.clearCache()],
  ];

  function stash(parsed: ParsedDataset, kind: 'import' | 'demo') {
    const now = Date.now();
    for (const [k, v] of previews) if (v.expires < now) previews.delete(k);
    while (previews.size >= 3) previews.delete(previews.keys().next().value!);
    const previewId = globalThis.crypto.randomUUID();
    previews.set(previewId, { parsed, expires: now + 15 * 60_000, kind });
    const dsId = kind === 'demo' ? 'demo' : `ds_${parsed.summary.sha256.slice(0, 12)}`;
    const existing = listDatasets(db).find((d) => d.id === dsId);
    return { previewId, kind, summary: parsed.summary, existing: existing ? { id: existing.id, name: existing.name, importedAt: existing.importedAt } : null };
  }

  return routes;
}

export interface ApiResult { status: number; body: unknown; /** The request body may be unread: the connection must not be reused. */ close?: boolean }

const fail = (status: number, code: string, message: string): ApiResult => ({ status, body: { error: { code, message } } });

/** Runs the matching route and maps every known error type to a status and a JSON error body. Never throws. */
export async function dispatch(routes: Route[], req: RouteRequest, url: URL, consoleName = 'server console'): Promise<ApiResult> {
  try {
    for (const [method, re, fn] of routes) {
      const m = re.exec(url.pathname);
      if (m && req.method === method) return { status: 200, body: await fn(req, url, m) };
    }
    return fail(404, 'not_found', 'No such endpoint.');
  } catch (e) {
    if (e instanceof HttpError) return { ...fail(e.status, 'http', e.message), close: e.status === 413 };
    if (e instanceof URIError) return fail(400, 'invalid', 'Malformed URL encoding.');
    if (e instanceof z.ZodError) return fail(400, 'invalid', e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
    if (e instanceof S.ServiceError) return fail(e.code === 'not_found' ? 404 : 400, e.code, e.message);
    if (e instanceof GeocodeError) return fail(GEO_STATUS[e.code], `geocode_${e.code}`, e.message);
    if (e instanceof ImportError) return fail(e.status, e.status === 413 ? 'import_limit' : 'import_invalid', e.message);
    // Unexpected errors: log the type and message only, never request bodies or personal data.
    console.error(`[recordsift] ${req.method} ${url.pathname} failed: ${(e as Error).name}: ${(e as Error).message}`);
    return fail(500, 'internal', `Unexpected error. Details were written to the ${consoleName}.`);
  }
}
