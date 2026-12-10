// Minimal zip writer (PKWARE APPNOTE local headers, central directory, end record; store or deflate).
// Used to pack the .mcpb bundle and to make synthetic archives in tests. Not zip64: fine below 4 GB and 65535 entries.
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../src/core/gedzip.ts';

export interface ZipInput {
  name: string;
  data: Uint8Array;
  /** Default: deflate. */
  store?: boolean;
  /** Unix mode bits, e.g. 0o755. Default 0o644. */
  mode?: number;
  /** Tests only: write these values into the headers instead of the true ones. */
  lie?: { size?: number; compressedSize?: number; crc32?: number; flags?: number; method?: number };
}

export function zip(inputs: ZipInput[], opts: { comment?: string; date?: Date } = {}): Uint8Array {
  const enc = new TextEncoder();
  const d = opts.date ?? new Date(Date.UTC(2026, 0, 1));
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const dosDate = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of inputs) {
    const name = enc.encode(f.name);
    const body = f.store ? f.data : new Uint8Array(deflateRawSync(f.data, { level: 9 }));
    const method = f.lie?.method ?? (f.store ? 0 : 8);
    const flags = f.lie?.flags ?? 0x0800; // names are UTF-8
    const crc = f.lie?.crc32 ?? crc32(f.data);
    const csize = f.lie?.compressedSize ?? body.length;
    const size = f.lie?.size ?? f.data.length;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, flags, true); lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true); lv.setUint32(14, crc, true); lv.setUint32(18, csize, true); lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, (3 << 8) | 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, flags, true); cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true); cv.setUint32(20, csize, true); cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(38, (((f.name.endsWith('/') ? 0o40000 : 0o100000) | (f.mode ?? 0o644)) << 16) >>> 0, true);
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    parts.push(local, body);
    central.push(cen);
    offset += local.length + body.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const comment = enc.encode(opts.comment ?? '');
  const end = new Uint8Array(22 + comment.length);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, inputs.length, true); ev.setUint16(10, inputs.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true); ev.setUint16(20, comment.length, true);
  end.set(comment, 22);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of all) { out.set(c, o); o += c.length; }
  return out;
}
