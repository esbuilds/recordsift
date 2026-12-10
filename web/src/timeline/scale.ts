// Pure geometry helpers for the timeline: axis ticks, age alignment, mark extents and in-lane staggering.
import type { ParsedDate } from '../api.ts';

export const OPEN_SPAN = 12; // years drawn for an open-ended before/after mark
export const FUZZ = 5; // visual half-width added to an approximate band

const MAJOR = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
const MINOR: Record<number, number[]> = { 2: [1], 5: [1], 10: [1, 5], 20: [5, 10], 50: [10], 100: [10, 50], 200: [50, 100], 500: [100], 1000: [100, 500] };

/** Labelled (major) and unlabelled (minor) tick steps in years for the current zoom. minor 0 = none. */
export function tickSteps(pxPerYear: number): { major: number; minor: number } {
  const major = MAJOR.find((s) => s * pxPerYear >= 56) ?? 1000;
  const minor = (MINOR[major] ?? []).find((s) => s * pxPerYear >= 7) ?? 0;
  return { major, minor };
}

/**
 * Years to subtract so a lane starts at the person's birth. Bounded births (exact, approximate, range)
 * use the midpoint of what the record allows. Unknown or open-ended births cannot be aligned: null.
 */
export function alignShift(birth: ParsedDate | null | undefined): number | null {
  return birth && birth.lo != null && birth.hi != null ? (birth.lo + birth.hi) / 2 : null;
}

export interface Extent { x0: number; x1: number; gx: number; pin: boolean }

/** Pixel extent of a date's band, and where its type glyph sits. A pin is a date known to the day or month. */
export function extentOf(d: ParsedDate, x: (year: number) => number): Extent {
  const { lo, hi } = d;
  if (d.kind === 'exact' && d.start?.m !== undefined && lo !== null) return { x0: x(lo), x1: x(lo), gx: x(lo), pin: true };
  if (d.kind === 'approximate' && lo !== null && hi !== null) {
    const x0 = x(lo - FUZZ), x1 = Math.max(x0 + 8, x(hi + FUZZ));
    return { x0, x1, gx: (x0 + x1) / 2, pin: false };
  }
  if (d.kind === 'before' || lo === null) {
    const x1 = x(hi!), x0 = x(hi! - OPEN_SPAN);
    return { x0, x1, gx: x1 - 7, pin: false };
  }
  if (d.kind === 'after' || hi === null) {
    const x0 = x(lo), x1 = x(lo + OPEN_SPAN);
    return { x0, x1, gx: x0 + 7, pin: false };
  }
  const a = x(lo), b = x(hi);
  const w = Math.max(5, b - a);
  const x0 = (a + b) / 2 - w / 2;
  return { x0, x1: x0 + w, gx: x0 + w / 2, pin: false };
}

/** First-fit row assignment for spans already sorted by start, so marks in the same years stack instead of overlapping. */
export function stagger(spans: [number, number][], gap = 3, maxRows = 6): { rows: number[]; count: number } {
  const ends: number[] = [];
  const rows = spans.map(([a, b]) => {
    let r = ends.findIndex((end) => end + gap <= a);
    if (r < 0) r = ends.length < maxRows ? ends.length : ends.indexOf(Math.min(...ends));
    ends[r] = Math.max(ends[r] ?? -Infinity, b);
    return r;
  });
  return { rows, count: ends.length };
}
