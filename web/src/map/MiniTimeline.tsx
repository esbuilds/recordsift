// A compact strip of the selected person's dated events above the map. It shares the hover highlight
// with the markers and the inspector, so pointing at an event here outlines its place on the map,
// and pointing at a marker outlines the events recorded there. Dates keep their uncertainty bands.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { KIND_TEXT, type TimelineEvent } from '../api.ts';
import { useMask } from '../privacy.tsx';
import type { YearRange } from '../App.tsx';
import { paintLinked, useHoverLink } from '../shell/hover.tsx';
import { Band, BandDefs, Tip, type TipHandle } from '../timeline/Band.tsx';
import { Glyph } from '../timeline/Glyph.tsx';
import { GROUP_LABEL, groupOf } from '../timeline/groups.ts';
import { extentOf, stagger, tickSteps } from '../timeline/scale.ts';

const AXIS_H = 18, ROW_H = 26, PAD = 14, MAX_ROWS = 3;

export const MiniTimeline = memo(function MiniTimeline({ events, name, eventId, onEvent, years, hasCoords }: {
  /** the selected person's events; undated ones are left out */
  events: TimelineEvent[]; name: string; eventId: string | null; onEvent: (id: string) => void; years: YearRange;
  hasCoords: (placeId: string) => boolean;
}) {
  const m = useMask();
  const rootRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<TipHandle<TimelineEvent>>(null);
  const [width, setWidth] = useState(640);
  const { set: setHover } = useHoverLink('timeline', (h) => paintLinked(rootRef.current, h, { person: false }));

  const dated = useMemo(() => events.filter((e) => e.date && (e.date.lo !== null || e.date.hi !== null)).sort((a, b) => (a.date!.lo ?? a.date!.hi!) - (b.date!.lo ?? b.date!.hi!)), [events]);
  const has = dated.length > 0;
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [has]);

  const layout = useMemo(() => {
    if (!dated.length) return null;
    const ys = dated.flatMap((e) => [e.date!.lo, e.date!.hi]).filter((y): y is number => y !== null);
    const d0 = Math.floor(Math.min(...ys) / 10) * 10 - 10, d1 = Math.ceil(Math.max(...ys) / 10) * 10 + 10;
    const plotW = width - 2 * PAD;
    const x = (y: number) => PAD + ((y - d0) / (d1 - d0)) * plotW;
    const plots = dated.map((e) => ({ e, ...extentOf(e.date!, x) }));
    const st = stagger(plots.map((p) => [Math.min(p.x0, p.gx - 12), Math.max(p.x1, p.gx + 12)]), 2, MAX_ROWS);
    const { major } = tickSteps(plotW / (d1 - d0));
    const ticks: number[] = [];
    for (let y = Math.ceil(d0 / major) * major; y <= d1; y += major) ticks.push(y);
    return { x, plots, rows: st.rows, height: AXIS_H + Math.max(1, st.count) * ROW_H + 4, ticks, d0, d1 };
  }, [dated, width]);

  if (!layout) return <p className="mini-tl-empty muted small">No dated events are recorded for {name}, so there is no time strip.</p>;
  const { x, plots, rows, height, ticks, d0, d1 } = layout;
  const inRange = (e: TimelineEvent) => !years || ((e.date!.hi ?? Infinity) >= years[0] && (e.date!.lo ?? -Infinity) <= years[1]);
  const where = (e: TimelineEvent) => (!e.place ? 'no place recorded' : hasCoords(e.place.id) ? m.place(e.place.raw) : `${m.place(e.place.raw)} (no coordinates, not on the map)`);

  return (
    <div className="mini-tl" ref={rootRef}>
      <div className="mini-tl-head"><span className="legend-title">Dated events for {name}</span><span className="muted small">Point at an event to outline its place on the map. Select it for the evidence.</span></div>
      <svg width={width} height={height} role="group" aria-label={`Dated events for ${name}, ${Math.round(d0)} to ${Math.round(d1)}`}>
        <defs><BandDefs /></defs>
        {years && <rect x={x(Math.max(d0, years[0]))} y={AXIS_H} width={Math.max(0, x(Math.min(d1, years[1])) - x(Math.max(d0, years[0])))} height={height - AXIS_H} className="year-window" />}
        {ticks.map((y) => <g key={y}><line x1={x(y)} x2={x(y)} y1={AXIS_H - 5} y2={height} className="tick" />{x(y) + 40 < width && <text x={x(y) + 4} y={AXIS_H - 7} className="tick-label">{y}</text>}</g>)}
        {plots.map((p, i) => {
          const { e } = p, d = e.date!;
          const top = AXIS_H + rows[i] * ROW_H, gy = top + 8, by = top + 15;
          const hx0 = Math.min(p.x0, p.gx - 12), hx1 = Math.max(p.x1, p.gx + 12);
          const link = { source: 'timeline' as const, eventId: e.id, personIds: e.personIds, placeId: e.place?.id ?? null };
          return (
            <g key={e.id} className={`mini-mark ${e.id === eventId ? 'selected' : ''} ${e.ownerKind === 'family' ? 'fam' : ''} ${inRange(e) ? '' : 'out'}`}
              tabIndex={0} role="button" data-hl-event={e.id} data-hl-place={e.place?.id}
              aria-label={`${m.event(e)}, ${m.date(d)}, ${where(e)}${inRange(e) ? '' : ', outside the year range'}`}
              onClick={() => onEvent(e.id)}
              onKeyDown={(k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); onEvent(e.id); } }}
              onPointerEnter={(ev) => { tipRef.current?.show(e, ev.clientX, ev.clientY); setHover(link); }}
              onPointerLeave={() => { tipRef.current?.hide(); setHover(null); }}
              onFocus={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); tipRef.current?.show(e, r.x + r.width / 2, r.bottom - 8); setHover(link); }}
              onBlur={() => { tipRef.current?.hide(); setHover(null); }}>
              <rect x={hx0} y={top} width={hx1 - hx0} height={ROW_H} rx={5} className="tl-hit" />
              <Band p={p} d={d} gy={gy} by={by} />
              <Glyph group={groupOf(e.tag)} cx={p.gx} cy={gy} />
            </g>
          );
        })}
      </svg>
      <Tip ref={tipRef}>{(e) => (
        <>
          <strong>{m.event(e)}</strong>
          <div className="muted">{GROUP_LABEL[groupOf(e.tag)]}</div>
          <div className="num">{m.date(e.date)}{KIND_TEXT[e.date!.kind] ? ` (${KIND_TEXT[e.date!.kind]})` : ''}</div>
          <div>{where(e)}</div>
          {!inRange(e) && <div className="muted">Outside the year range, so not drawn on the map.</div>}
        </>
      )}</Tip>
    </div>
  );
});
