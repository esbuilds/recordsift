// Canvas backend for a scene: the preview on screen and the PNG file. Uses the fonts the page has loaded.
import { MONO, SANS, type Fill, type Scene } from './scene.ts';

function hatch(ctx: CanvasRenderingContext2D, line: string, bg: string): CanvasPattern | string {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 12;
  const t = tile.getContext('2d');
  if (!t) return bg;
  t.fillStyle = bg; t.fillRect(0, 0, 12, 12);
  t.strokeStyle = line; t.lineWidth = 1.5;
  // Two diagonals per tile so the pattern joins across tile edges.
  for (const o of [-6, 0, 6, 12]) { t.beginPath(); t.moveTo(o - 2, 14); t.lineTo(o + 14, -2); t.stroke(); }
  return ctx.createPattern(tile, 'repeat') ?? bg;
}

/** Draws the scene at `scale` device pixels per unit and sizes the canvas to match. */
export function paint(canvas: HTMLCanvasElement, scene: Scene, scale: number) {
  canvas.width = Math.round(scene.w * scale);
  canvas.height = Math.round(scene.h * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const patterns = new Map<string, CanvasPattern | string>();
  const fillOf = (f: Fill) => {
    if (typeof f === 'string') return f;
    const key = `${f.hatch}|${f.bg}`;
    if (!patterns.has(key)) patterns.set(key, hatch(ctx, f.hatch, f.bg));
    return patterns.get(key)!;
  };
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = scene.bg;
  ctx.fillRect(0, 0, scene.w, scene.h);
  for (const s of scene.shapes) {
    if (s.t === 'text') {
      ctx.save();
      ctx.font = `${s.weight ?? 400} ${s.size}px ${s.mono ? MONO : SANS}`;
      ctx.fillStyle = s.fill;
      ctx.textAlign = s.anchor === 'middle' ? 'center' : s.anchor ?? 'start';
      ctx.textBaseline = 'alphabetic';
      ctx.translate(s.x, s.y);
      if (s.rotate) ctx.rotate((s.rotate * Math.PI) / 180);
      ctx.fillText(s.text, 0, 0);
      ctx.restore();
      continue;
    }
    let path: Path2D;
    if (s.t === 'path') path = new Path2D(s.d);
    else {
      path = new Path2D();
      if (s.t === 'rect') { if (s.r) path.roundRect(s.x, s.y, s.w, s.h, s.r); else path.rect(s.x, s.y, s.w, s.h); }
      else if (s.t === 'circle') path.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
      else { path.moveTo(s.x1, s.y1); path.lineTo(s.x2, s.y2); }
    }
    if (s.t !== 'line' && s.fill) { ctx.fillStyle = fillOf(s.fill); ctx.fill(path); }
    if (s.stroke) {
      ctx.strokeStyle = s.stroke;
      ctx.lineWidth = s.sw ?? 1;
      ctx.setLineDash(s.dash ? s.dash.split(/[ ,]+/).map(Number) : []);
      ctx.stroke(path);
    }
  }
}

export function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function pngBlob(scene: Scene, scale = 2): Promise<Blob> {
  await document.fonts?.ready;
  const canvas = document.createElement('canvas');
  paint(canvas, scene, scale);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the image.'))), 'image/png'));
}
