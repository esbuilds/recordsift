// A share artifact is a flat list of shapes and text (a "scene"). The scene is built by pure functions from
// data that has already been through the output mask, then written out two ways: `toSvg` here (a standalone
// SVG file) and `paint` in paint.ts (a canvas, for the preview and the PNG). Nothing here touches the DOM or
// the network, so the whole path from data to file content can be unit tested.
import type { Protection } from '../mask.ts';

export type Fill = string | { hatch: string; bg: string };
export type Anchor = 'start' | 'middle' | 'end';

export type Shape =
  | { t: 'rect'; x: number; y: number; w: number; h: number; r?: number; fill?: Fill; stroke?: string; sw?: number; dash?: string }
  | { t: 'path'; d: string; fill?: Fill; stroke?: string; sw?: number; dash?: string }
  | { t: 'line'; x1: number; y1: number; x2: number; y2: number; stroke: string; sw?: number; dash?: string }
  | { t: 'circle'; cx: number; cy: number; r: number; fill?: Fill; stroke?: string; sw?: number; dash?: string }
  | { t: 'text'; x: number; y: number; text: string; size: number; fill: string; weight?: number; mono?: boolean; anchor?: Anchor; rotate?: number };

export interface Scene { w: number; h: number; bg: string; shapes: Shape[] }

/** One finished artifact: what is drawn, how it is described, and what the file is called. */
export interface Artifact {
  scene: Scene;
  /** Alt text. Built from the same masked data as the scene. */
  alt: string;
  /** File name without extension. Never contains a personal name. */
  fileBase: string;
  protection: Protection;
  /** People left unnamed or blank because they may be living. */
  hiddenPeople: number;
}

// Colours are literal because an exported file cannot refer to the app's CSS variables. They mirror the
// light and dark tokens in styles.css; `series` is Okabe-Ito blue (sky blue on dark for contrast).
export interface Palette { bg: string; sunken: string; line: string; lineStrong: string; text: string; text2: string; muted: string; series: string }
export const PALETTES: Record<'light' | 'dark', Palette> = {
  light: { bg: '#ffffff', sunken: '#f3f3f4', line: '#e6e6e8', lineStrong: '#c9c9cd', text: '#18181b', text2: '#3f3f46', muted: '#6b6b74', series: '#0072B2' },
  dark: { bg: '#161719', sunken: '#222326', line: '#2c2d30', lineStrong: '#4a4b50', text: '#ececee', text2: '#c4c4c9', muted: '#9a9aa3', series: '#56B4E9' },
};

export const SANS = "'Geist Variable', 'Geist', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
export const MONO = "'Geist Mono Variable', 'Geist Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
/** `t` of the way from colour a to colour b (both #rrggbb). */
export function mix(a: string, b: string, t: number): string {
  const x = hex(a), y = hex(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
/** Relative luminance, used to choose readable text over a fill. */
export function luminance(c: string): number {
  const [r, g, b] = hex(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const inkOn = (fill: string) => (luminance(fill) > 0.36 ? '#18181b' : '#ffffff');

/** Estimated text width. Slightly generous, so text sized with it does not overflow when the real font is narrower or wider. */
export const textWidth = (text: string, size: number, o: { mono?: boolean; weight?: number } = {}) =>
  [...text].length * size * (o.mono ? 0.62 : (o.weight ?? 400) >= 600 ? 0.6 : 0.56);

/** Shrinks text towards `min` to fit `max` width, then cuts it with an ellipsis. Null when nothing useful fits. */
export function fitText(text: string, max: number, size: number, o: { mono?: boolean; weight?: number; min?: number } = {}): { text: string; size: number } | null {
  const min = o.min ?? Math.max(9, size * 0.7);
  for (let s = size; s >= min - 0.01; s -= 0.5) if (textWidth(text, s, o) <= max) return { text, size: s };
  const chars = [...text];
  const keep = Math.floor(max / (textWidth('x', min, o))) - 1;
  return keep >= 3 ? { text: chars.slice(0, keep).join('').trimEnd() + '…', size: min } : null;
}

/** Greedy word wrap by estimated width, at most `maxLines` lines (the last one is cut with an ellipsis). */
export function wrapText(text: string, max: number, size: number, maxLines = 2, o: { mono?: boolean; weight?: number } = {}): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (textWidth(next, size, o) <= max || !cur) cur = next;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = (fitText(`${kept[maxLines - 1]} …`, max, size, { ...o, min: size })?.text ?? kept[maxLines - 1]).replace(/\s*…+$/, '') + '…';
  return kept;
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Standalone SVG document. `alt` becomes the accessible title, so the description travels with the file. */
export function toSvg(scene: Scene, alt: string): string {
  const hatches = new Map<string, string>();
  const paint = (f: Fill | undefined) => {
    if (!f) return 'none';
    if (typeof f === 'string') return f;
    const key = `${f.hatch}|${f.bg}`;
    if (!hatches.has(key)) hatches.set(key, `h${hatches.size}`);
    return `url(#${hatches.get(key)})`;
  };
  const stroke = (s: { stroke?: string; sw?: number; dash?: string }) => (s.stroke ? ` stroke="${s.stroke}" stroke-width="${n(s.sw ?? 1)}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}` : '');
  const body = scene.shapes.map((s) => {
    switch (s.t) {
      case 'rect': return `<rect x="${n(s.x)}" y="${n(s.y)}" width="${n(s.w)}" height="${n(s.h)}"${s.r ? ` rx="${n(s.r)}"` : ''} fill="${paint(s.fill)}"${stroke(s)}/>`;
      case 'path': return `<path d="${s.d}" fill="${paint(s.fill)}"${stroke(s)}/>`;
      case 'line': return `<line x1="${n(s.x1)}" y1="${n(s.y1)}" x2="${n(s.x2)}" y2="${n(s.y2)}"${stroke(s)}/>`;
      case 'circle': return `<circle cx="${n(s.cx)}" cy="${n(s.cy)}" r="${n(s.r)}" fill="${paint(s.fill)}"${stroke(s)}/>`;
      case 'text': return `<text x="${n(s.x)}" y="${n(s.y)}" font-family="${esc(s.mono ? MONO : SANS)}" font-size="${n(s.size)}" font-weight="${s.weight ?? 400}" fill="${s.fill}" text-anchor="${s.anchor ?? 'start'}"${s.rotate ? ` transform="rotate(${n(s.rotate)} ${n(s.x)} ${n(s.y)})"` : ''}>${esc(s.text)}</text>`;
    }
  });
  const defs = [...hatches].map(([key, id]) => {
    const [line, bg] = key.split('|');
    return `<pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="${bg}"/><line x1="0" y1="0" x2="0" y2="6" stroke="${line}" stroke-width="1.5"/></pattern>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${scene.w} ${scene.h}" width="${scene.w}" height="${scene.h}" role="img" aria-labelledby="t">`,
    `<title id="t">${esc(alt)}</title>`,
    defs.length ? `<defs>${defs.join('')}</defs>` : '',
    `<rect width="${scene.w}" height="${scene.h}" fill="${scene.bg}"/>`,
    ...body,
    '</svg>',
  ].filter(Boolean).join('\n');
}

/** Every piece of text an artifact carries, for checks that nothing private is in it. */
export const sceneText = (scene: Scene) => scene.shapes.flatMap((s) => (s.t === 'text' ? [s.text] : []));

// ---------- parts shared by the three artifacts
export const CARD = { w: 1200, pad: 56 };

export function header(p: Palette, title: string, subtitle: string, eyebrow = ''): Shape[] {
  const max = CARD.w - 2 * CARD.pad;
  const t = fitText(title, max, 34, { weight: 600, min: 22 }) ?? { text: title, size: 22 };
  return [
    ...(eyebrow ? [{ t: 'text', x: CARD.pad, y: 44, text: eyebrow, size: 14, weight: 600, fill: p.muted } as Shape] : []),
    { t: 'text', x: CARD.pad, y: eyebrow ? 86 : 78, text: t.text, size: t.size, weight: 600, fill: p.text },
    { t: 'text', x: CARD.pad, y: eyebrow ? 116 : 110, text: fitText(subtitle, max, 17)?.text ?? '', size: 17, fill: p.text2 },
  ];
}

/** Rule, the product line, and on the right what the protection level did (empty when nothing was hidden). */
export function footer(p: Palette, h: number, note: string): Shape[] {
  const y = h - 30;
  const out: Shape[] = [
    { t: 'line', x1: CARD.pad, y1: h - 62, x2: CARD.w - CARD.pad, y2: h - 62, stroke: p.line },
    { t: 'text', x: CARD.pad, y, text: 'Made with Recordsift', size: 14, weight: 500, fill: p.muted },
  ];
  if (note) out.push({ t: 'text', x: CARD.w - CARD.pad, y, text: note, size: 14, fill: p.muted, anchor: 'end' });
  return out;
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
