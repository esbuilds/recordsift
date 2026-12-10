// Browser build only. Sends API calls to the worker instead of over HTTP. web/src/api.ts routes here, so
// components call api() exactly as they do against the Node server.
import { ApiError } from '../api.ts';
import type { FromWorker, ToWorker } from './worker.ts';
import type { ApiResult } from '../../../src/server/route.ts';

/** Fired on window after any successful change, so the storage bar can refresh what it shows. */
export const CHANGED = 'recordsift:changed';

let worker: Worker | null = null;
let seq = 0;
let broken: string | null = null;
const pending = new Map<number, (r: ApiResult) => void>();

function start(mode: 'browser' | 'demo'): Worker {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'recordsift' });
  w.onmessage = (e: MessageEvent<FromWorker>) => {
    const done = pending.get(e.data.id);
    pending.delete(e.data.id);
    done?.(e.data.result);
  };
  w.onerror = () => {
    broken = 'The in-browser database could not start. Reload the page, or try a current version of Chrome, Edge, Firefox or Safari.';
    for (const done of pending.values()) done({ status: 500, body: { error: { message: broken } } });
    pending.clear();
  };
  w.postMessage({ type: 'init', mode } satisfies ToWorker);
  return w;
}

const bytesOf = (body: BodyInit | null | undefined): Uint8Array | string | null => {
  if (body == null) return null;
  if (typeof body === 'string') return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new Error('Unsupported request body.');
};

export async function localApi<T>(mode: 'browser' | 'demo', path: string, init: RequestInit = {}): Promise<T> {
  if (broken) throw new ApiError(broken, 500);
  worker ??= start(mode);
  const method = (init.method ?? 'GET').toUpperCase();
  const id = ++seq;
  const request = { method, path, headers: (init.headers ?? {}) as Record<string, string>, body: bytesOf(init.body) };
  const result = await new Promise<ApiResult>((resolve) => {
    pending.set(id, resolve);
    worker!.postMessage({ type: 'call', id, request } satisfies ToWorker);
  });
  if (result.status !== 200) {
    const message = (result.body as { error?: { message?: string } } | null)?.error?.message;
    throw new ApiError(message ?? `Request failed (${result.status}).`, result.status);
  }
  if (method !== 'GET' && !path.endsWith('/preview')) window.dispatchEvent(new Event(CHANGED));
  return result.body as T;
}
