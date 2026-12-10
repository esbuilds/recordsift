import type * as S from '../../src/core/service.ts';
import type { findResearchGaps } from '../../src/core/rules.ts';
import type { ImportSummary, ParsedDate, PersonRef } from '../../src/shared/types.ts';

export type { ParsedDate, PersonRef, ImportSummary };
export type PersonDetail = ReturnType<typeof S.getPerson>;
export type SearchResult = ReturnType<typeof S.searchPeople>;
export type GraphData = ReturnType<typeof S.graphNeighborhood>;
export type TimelineData = ReturnType<typeof S.getTimeline>;
export type TimelineEvent = TimelineData['events'][number];
export type Relationship = ReturnType<typeof S.findRelationship>;
export type Research = ReturnType<typeof findResearchGaps>;
export type Coverage = ReturnType<typeof S.coverage>;
export type Place = ReturnType<typeof S.listPlaces>[number];
export interface DatasetRow { id: string; name: string; kind: 'demo' | 'import'; fileName: string; importedAt: string; stats: ImportSummary['stats']; warningCounts: ImportSummary['warningCounts'] }
export interface Preview { previewId: string; kind: 'demo' | 'import'; summary: ImportSummary; existing: { id: string; name: string; importedAt: string } | null }

/** Carries the HTTP status so callers can tell "this id does not exist" (404) from a server or network failure. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}
export const isMissing = (e: unknown) => e instanceof ApiError && e.status === 404;

/** Set at build time (vite.config.ts). 'server': the UI talks to the local Node server over HTTP.
    'browser' and 'demo': there is no server, and the same API runs in a Web Worker inside this page. */
declare const __RECORDSIFT_MODE__: 'server' | 'browser' | 'demo' | undefined;
export const MODE: 'server' | 'browser' | 'demo' = typeof __RECORDSIFT_MODE__ === 'undefined' ? 'server' : __RECORDSIFT_MODE__;

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  // The test is written out here so the server build drops the worker code entirely.
  if (typeof __RECORDSIFT_MODE__ !== 'undefined' && __RECORDSIFT_MODE__ !== 'server') {
    const { localApi } = await import('./local/client.ts');
    return localApi<T>(__RECORDSIFT_MODE__, path, init);
  }
  const isJson = typeof init.body === 'string';
  const res = await fetch(path, {
    ...init,
    headers: { 'x-recordsift-client': '1', ...(isJson ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string>) },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(body?.error?.message ?? `Request failed (${res.status}).`, res.status);
  return body as T;
}

export const qs = (o: Record<string, string | number | boolean | undefined | null | string[]>) =>
  new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) ? [] : [[k, Array.isArray(v) ? v.join(',') : String(v)]]))).toString();

export const KIND_TEXT: Record<string, string> = {
  exact: '', approximate: 'approximate', before: 'before', after: 'after', range: 'within range', period: 'period', unknown: 'no date', unparsed: 'as written',
};

export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
