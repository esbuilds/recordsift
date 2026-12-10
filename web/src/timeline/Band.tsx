// The date band of a timeline mark: when the event happened and how certain the date is.
// Shared by the main timeline and the map's mini timeline so both draw uncertainty the same way.
import { useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import type { ParsedDate } from '../api.ts';
import type { Extent } from './scale.ts';
import './timeline.css';

/** Gradients and hatch used by the bands. Render once inside the svg that draws them. */
export function BandDefs() {
  return (
    <>
      <linearGradient id="fuzz"><stop offset="0" className="fz0" /><stop offset="0.5" className="fz1" /><stop offset="1" className="fz0" /></linearGradient>
      <linearGradient id="fade-left"><stop offset="0" className="fz0" /><stop offset="1" className="fz1" /></linearGradient>
      <linearGradient id="fade-right"><stop offset="0" className="fz1" /><stop offset="1" className="fz0" /></linearGradient>
      <pattern id="hatch-t" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" className="hatch-bg" /><line x1="0" y1="0" x2="0" y2="5" className="hatch-line" /></pattern>
    </>
  );
}

/** `gy` is the centre of the type shape above the band, `by` the top of the band, `bh` its height. */
export function Band({ p, d, gy, by, bh = 8 }: { p: Extent; d: ParsedDate; gy: number; by: number; bh?: number }) {
  const w = p.x1 - p.x0;
  let band: ReactNode;
  if (p.pin) band = <line x1={p.x0} x2={p.x0} y1={gy + 5} y2={by + bh} className="tl-pin" />;
  else if (d.kind === 'approximate') {
    const mid = (p.x0 + p.x1) / 2;
    band = <><rect x={p.x0} y={by} width={w} height={bh} rx={4} fill="url(#fuzz)" className="tl-soft" /><line x1={mid} x2={mid} y1={by - 1} y2={by + bh + 1} className="approx-tick" /></>;
  } else if (d.kind === 'before') band = <><rect x={p.x0} y={by} width={w} height={bh} fill="url(#fade-left)" className="tl-soft" /><line x1={p.x1} x2={p.x1} y1={by - 2} y2={by + bh + 2} className="bound" /></>;
  else if (d.kind === 'after') band = <><rect x={p.x0} y={by} width={w} height={bh} fill="url(#fade-right)" className="tl-soft" /><line x1={p.x0} x2={p.x0} y1={by - 2} y2={by + bh + 2} className="bound" /></>;
  else if (d.kind === 'range') band = <rect x={p.x0} y={by} width={w} height={bh} rx={2} fill="url(#hatch-t)" className="tl-range" />;
  else band = <rect x={p.x0} y={by} width={w} height={bh} rx={d.kind === 'period' ? 2 : 1} className={d.kind === 'period' ? 'tl-period' : 'tl-bar'} />;
  return (
    <>
      {band}
      {d.lo === null && <CaretLeft x={p.x0 - 11} y={by - 1} size={10} weight="bold" className="tl-caret" aria-hidden />}
      {d.hi === null && <CaretRight x={p.x1 + 1} y={by - 1} size={10} weight="bold" className="tl-caret" aria-hidden />}
    </>
  );
}

export interface TipHandle<T> { show: (item: T, x: number, y: number) => void; hide: () => void }

/**
 * Pointer and focus tooltip that keeps its own state, so showing it does not re-render the chart it describes.
 * `children` renders the body for the hovered item.
 */
export function Tip<T>({ ref, children }: { ref: Ref<TipHandle<T>>; children: (item: T) => ReactNode }) {
  const [at, setAt] = useState<{ item: T; x: number; y: number } | null>(null);
  useImperativeHandle(ref, () => ({ show: (item, x, y) => setAt({ item, x, y }), hide: () => setAt(null) }), []);
  if (!at) return null;
  const left = Math.min(at.x + 12, window.innerWidth - 276);
  const top = at.y + 150 > window.innerHeight ? at.y - 130 : at.y + 14;
  return <div className="tooltip" style={{ left, top }} role="tooltip">{children(at.item)}</div>;
}
