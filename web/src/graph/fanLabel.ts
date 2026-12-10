// Label ladder for a fan segment. The text shown depends on the room the segment has on screen:
// full name (one line, or two when there is room), then the last word of the name plus years,
// then initials, then nothing. Nothing is cut off with an ellipsis; the full name is always in the
// segment's accessible name and in its detail card.
// The app has no separate surname field, so "last word of the name" stands in for a surname here.

export type LabelClass = 'fan-name' | 'fan-life' | 'fan-tags';
export interface LabelLine { cls: LabelClass; text: string; size: number }
export type LabelLevel = 'full' | 'short' | 'initials' | 'none';

const FONT: Record<LabelClass, { weight: number; mono: boolean; est: number }> = {
  'fan-name': { weight: 600, mono: false, est: 0.56 },
  'fan-life': { weight: 400, mono: true, est: 0.61 },
  'fan-tags': { weight: 600, mono: false, est: 0.56 },
};
const LINE = 1.22; // line height as a multiple of the font size
const MARGIN = 1.04; // measured widths are padded a little: a webfont may still be loading

let ctx: CanvasRenderingContext2D | null | undefined;
let families: { font: string; mono: string } | null = null;
const cache = new Map<string, number>();

/** Forget measured widths (call once webfonts have loaded). */
export function resetLabelMetrics() { cache.clear(); families = null; }

/** Width of `text` at 1px font size, measured with a canvas when one is available. */
function unitWidth(cls: LabelClass, text: string): number {
  const key = cls + '\n' + text;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const f = FONT[cls];
  let w = text.length * f.est;
  if (ctx === undefined) ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (ctx) {
    if (!families) {
      const cs = getComputedStyle(document.documentElement);
      families = { font: cs.getPropertyValue('--font').trim() || 'sans-serif', mono: cs.getPropertyValue('--mono').trim() || 'monospace' };
    }
    ctx.font = `${f.weight} 100px ${f.mono ? families.mono : families.font}`;
    const measured = ctx.measureText(text).width / 100;
    if (measured > 0) w = measured;
  }
  w *= MARGIN;
  cache.set(key, w);
  return w;
}

export const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 4).map((w) => [...w][0].toUpperCase() + '.').join(' ');

export interface LabelRoom {
  /** name as shown (already through the privacy mask) */
  name: string;
  /** true when `name` is a privacy placeholder: its last word is the tag, and real initials must not be derived */
  masked: boolean;
  life: string;
  tags: string;
  /** room across the stack of lines */
  thick: number;
  /** room along a line whose top edge sits `offset` into the stack */
  len: (offset: number, size: number) => number;
  /** font sizes for name, life and tags */
  sizes: [number, number, number];
}

export function fanLabel(o: LabelRoom): { level: LabelLevel; lines: LabelLine[] } {
  const [sn, sl, st] = o.sizes;
  const lines: LabelLine[] = [];
  let used = 0;
  const fits = (cls: LabelClass, text: string, size: number, at = used) => at + size * LINE <= o.thick + 0.01 && unitWidth(cls, text) * size <= o.len(at, size);
  const push = (cls: LabelClass, text: string, size: number) => {
    if (!text || !fits(cls, text, size)) return false;
    lines.push({ cls, text, size });
    used += size * LINE;
    return true;
  };
  const extras = () => { push('fan-life', o.life, sl); push('fan-tags', o.tags, st); };

  const words = o.name.split(/\s+/).filter(Boolean);
  if (push('fan-name', o.name, sn)) { extras(); return { level: 'full', lines }; }

  // Full name on two lines, split where the longer half is shortest.
  if (words.length > 1) {
    let best: [string, string] | null = null, bestW = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
      const w = Math.max(unitWidth('fan-name', a), unitWidth('fan-name', b));
      if (w < bestW) { bestW = w; best = [a, b]; }
    }
    if (best && fits('fan-name', best[0], sn, 0) && fits('fan-name', best[1], sn, sn * LINE)) {
      push('fan-name', best[0], sn); push('fan-name', best[1], sn);
      extras();
      return { level: 'full', lines };
    }
    if (push('fan-name', words[words.length - 1], sn)) { push('fan-life', o.life, sl); return { level: 'short', lines }; }
  }
  const tiny = o.masked ? words[words.length - 1] ?? '' : initialsOf(o.name);
  if (push('fan-name', tiny, sn)) return { level: 'initials', lines };
  return { level: 'none', lines: [] };
}

export const lineHeight = (size: number) => size * LINE;
