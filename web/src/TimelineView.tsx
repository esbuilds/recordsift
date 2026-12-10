// Life timeline. Each mark is two layers: a shape that names the event type, and a band beneath it that
// shows when the event happened and how certain the date is. The shape never sits on the time band, so
// an uncertain date is never read as a point.
import { useEffect, useMemo, useRef, useState } from 'react';
import { select, type Selection } from 'd3-selection';
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { ArrowCounterClockwise, CaretLeft, CaretRight, MagnifyingGlassMinus, MagnifyingGlassPlus, X } from '@phosphor-icons/react';
import { idList, paintLinked, useHoverLink } from './shell/hover.tsx';
import { Band, BandDefs, Tip, type TipHandle } from './timeline/Band.tsx';
import { api, qs, KIND_TEXT, type PersonRef, type TimelineData, type TimelineEvent } from './api.ts';
import { useMask } from './privacy.tsx';
import type { YearRange } from './App.tsx';
import { EVENT_GROUPS, GROUP_LABEL, groupOf } from './timeline/groups.ts';
import { Glyph } from './timeline/Glyph.tsx';
import { alignShift, extentOf, stagger, tickSteps, type Extent } from './timeline/scale.ts';
import { ComparePicker } from './timeline/ComparePicker.tsx';
import './timeline/timeline.css';

const LABEL_W = 176, AXIS_H = 30, ROW_H = 26, LANE_TOP = 6, LANE_BOTTOM = 12;
const MAX_COMPARE = 10; // server limit for the compare= parameter
type Mode = 'calendar' | 'age';
interface Plot extends Extent { e: TimelineEvent; li: number; row: number }

export function TimelineView({ personId, datasetId, eventId, onEvent, years, onYears }: {
  personId: string; datasetId: string; eventId: string | null; onEvent: (id: string) => void; years: YearRange; onYears: (r: YearRange) => void;
}) {
  const m = useMask();
  const [relatives, setRelatives] = useState(true);
  const [duringLife, setDuringLife] = useState(false);
  const [mode, setMode] = useState<Mode>('calendar');
  const [compare, setCompare] = useState<PersonRef[]>([]);
  const [data, setData] = useState<TimelineData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(800);
  const [t, setT] = useState<ZoomTransform>(zoomIdentity);
  const rootRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<TipHandle<{ e: TimelineEvent; li: number }>>(null);
  // Linked highlight: classes on the rendered marks and lanes, so a hover here or elsewhere never re-renders the chart.
  const { set: setHover } = useHoverLink('timeline', (h) => paintLinked(rootRef.current, h));
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const crossRef = useRef<SVGGElement>(null);
  const crossFn = useRef<(px: number | null) => void>(() => {});
  const userZoomed = useRef(false);

  const compared = compare.filter((p) => p.id !== personId);
  const compareKey = compared.map((p) => p.id).join(',');
  useEffect(() => { setCompare([]); }, [datasetId]);
  useEffect(() => {
    let live = true;
    api<TimelineData>(`/api/timeline?${qs({ person: personId, relatives: relatives ? '1' : '0', compare: compareKey })}`)
      .then((d) => live && (setData(d), setError(null))).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [personId, relatives, compareKey]);

  const ready = !!data && !error;
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  const lanes = useMemo(() => data?.lanes ?? [], [data]);
  const laneIndex = useMemo(() => new Map(lanes.map((l, i) => [l.personId, i])), [lanes]);
  // Years subtracted per lane. 0 in calendar mode; null = this lane cannot be aligned by age.
  const shifts = useMemo(() => lanes.map((l) => (mode === 'age' ? alignShift(l.person.birth) : 0)), [lanes, mode]);

  const focus = lanes[0]?.person;
  const lifeBounds: [number, number | null] | null = focus?.birth?.lo != null ? [focus.birth.lo, focus.death?.hi ?? null] : null;
  const events = useMemo(() => {
    if (!data) return [];
    if (!duringLife || !lifeBounds) return data.events;
    return data.events.filter((e) => e.personIds.includes(personId) || ((e.date!.hi ?? Infinity) >= lifeBounds[0] && (lifeBounds[1] === null || (e.date!.lo ?? -Infinity) <= lifeBounds[1])));
  }, [data, duringLife, lifeBounds?.[0], lifeBounds?.[1], personId]); // eslint-disable-line react-hooks/exhaustive-deps

  const [d0, d1] = useMemo(() => {
    const ys: number[] = [];
    for (const e of events) for (const pid of e.personIds) {
      const s = shifts[laneIndex.get(pid) ?? -1];
      if (s == null) continue;
      if (e.date!.lo !== null) ys.push(e.date!.lo - s);
      if (e.date!.hi !== null) ys.push(e.date!.hi - s);
    }
    if (!ys.length) return mode === 'age' ? [0, 90] : [1800, 1950];
    return [Math.floor(Math.min(...ys) / 10) * 10 - 10, Math.ceil(Math.max(...ys) / 10) * 10 + 10];
  }, [events, shifts, laneIndex, mode]);
  const plotW = width - LABEL_W - 16;
  const base = (y: number) => ((y - d0) / (d1 - d0)) * plotW;
  const x = (y: number) => t.applyX(base(y));
  const inv = (px: number) => d0 + (t.invertX(px) / plotW) * (d1 - d0);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const z = d3zoom<SVGSVGElement, unknown>().scaleExtent([0.5, 80])
      .on('zoom', (e) => { setT(e.transform); if (e.sourceEvent) userZoomed.current = true; });
    select(svg).call(z).on('dblclick.zoom', null);
    zoomRef.current = z;
    return () => { select(svg).on('.zoom', null); };
  }, [ready]);
  useEffect(() => {
    if (!userZoomed.current || mode !== 'calendar') return;
    const h = setTimeout(() => onYears([Math.max(d0, inv(0)), Math.min(d1, inv(plotW))]), 300);
    return () => clearTimeout(h);
  }, [t]); // eslint-disable-line react-hooks/exhaustive-deps

  const withZoom = (fn: (sel: Selection<SVGSVGElement, unknown, null, undefined>, z: ZoomBehavior<SVGSVGElement, unknown>) => void) => {
    if (svgRef.current && zoomRef.current) fn(select<SVGSVGElement, unknown>(svgRef.current), zoomRef.current);
  };
  const resetZoom = () => {
    withZoom((s, z) => s.call(z.transform, zoomIdentity));
    userZoomed.current = false;
    if (mode === 'calendar') onYears(null);
  };
  const zoomBy = (k: number) => { userZoomed.current = true; withZoom((s, z) => s.call(z.scaleBy, k)); };
  const panBy = (px: number) => { userZoomed.current = true; withZoom((s, z) => s.call(z.translateBy, px / t.k, 0)); };
  const changeMode = (v: Mode) => {
    if (v === mode) return;
    setMode(v);
    withZoom((s, z) => s.call(z.transform, zoomIdentity));
    userZoomed.current = false;
  };
  const onSvgKey = (k: React.KeyboardEvent) => {
    if (k.key === 'ArrowLeft') { k.preventDefault(); panBy(80); }
    else if (k.key === 'ArrowRight') { k.preventDefault(); panBy(-80); }
    else if (k.key === '+' || k.key === '=') { k.preventDefault(); zoomBy(1.5); }
    else if (k.key === '-') { k.preventDefault(); zoomBy(1 / 1.5); }
  };

  // The crosshair follows the pointer without re-rendering the chart.
  crossFn.current = (px) => {
    const g = crossRef.current;
    if (!g) return;
    if (px === null || px < 0 || px > plotW) { g.style.display = 'none'; return; }
    const v = Math.floor(inv(px));
    const text = mode === 'age' ? `age ${v}` : String(v);
    const half = mode === 'age' ? 30 : 22;
    g.style.display = '';
    g.setAttribute('transform', `translate(${px},0)`);
    const pill = g.querySelector('g')!;
    pill.setAttribute('transform', `translate(${Math.min(plotW - half, Math.max(half, px)) - px},0)`);
    const rect = pill.querySelector('rect')!;
    rect.setAttribute('x', String(-half)); rect.setAttribute('width', String(half * 2));
    pill.querySelector('text')!.textContent = text;
  };
  const onPointer = (ev: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    crossFn.current(ev.buttons ? null : ev.clientX - r.left - LABEL_W);
  };

  if (error) return <div className="callout callout-error" role="alert">{error}</div>;
  if (!data) return <div className="loading" role="status">Loading timeline…</div>;

  // Place every (event, lane) pair, then stack marks that would collide inside a lane.
  const perLane: Plot[][] = lanes.map(() => []);
  const skipped = lanes.map(() => 0);
  const plots: Plot[] = [];
  for (const e of events) for (const pid of e.personIds) {
    const li = laneIndex.get(pid);
    if (li === undefined) continue;
    const s = shifts[li];
    if (s === null) { skipped[li]++; continue; }
    const p: Plot = { e, li, row: 0, ...extentOf(e.date!, (y) => x(y - s)) };
    perLane[li].push(p); plots.push(p);
  }
  const laneH = perLane.map((ps) => {
    const st = stagger(ps.map((p) => [Math.min(p.x0, p.gx - 12), Math.max(p.x1, p.gx + 12)]));
    ps.forEach((p, i) => { p.row = st.rows[i]; });
    return LANE_TOP + Math.max(1, st.count) * ROW_H + LANE_BOTTOM;
  });
  const laneTop: number[] = [];
  laneH.reduce((acc, h, i) => (laneTop[i] = acc, acc + h), AXIS_H);
  const height = AXIS_H + laneH.reduce((a, b) => a + b, 0) + 6;

  const pxPerYear = (plotW / (d1 - d0)) * t.k;
  const { major, minor } = tickSteps(pxPerYear);
  const v0 = inv(0), v1 = inv(plotW);
  const majors: number[] = [], minors: number[] = [];
  for (let y = Math.ceil(v0 / major) * major; y <= v1; y += major) majors.push(y);
  if (minor) for (let y = Math.ceil(v0 / minor) * minor; y <= v1; y += minor) if (y % major !== 0) minors.push(y);

  const ageText = (e: TimelineEvent, li: number) => {
    const b = lanes[li].person.birth, d = e.date!;
    const s = alignShift(b);
    if (s === null || d.lo === null || d.hi === null || groupOf(e.tag) === 'birth') return null;
    const a = (d.lo + d.hi) / 2 - s;
    if (a < 0) return null;
    const precise = d.kind === 'exact' && d.start?.m !== undefined && b!.kind === 'exact' && b!.start?.m !== undefined;
    return `${precise ? 'Age' : 'Age about'} ${Math.floor(a)}, calculated from the recorded birth`;
  };

  const mark = (p: Plot) => {
    const { e, li } = p;
    const d = e.date!;
    const top = laneTop[li] + LANE_TOP + p.row * ROW_H;
    const gy = top + 8, by = top + 15, bh = 8;
    const w = p.x1 - p.x0;
    const link = { source: 'timeline' as const, eventId: e.id, personIds: e.personIds, placeId: e.place?.id ?? null };
    // Keep the type shape over the visible part of a long band.
    const lo = Math.max(p.x0, 0) + 8, hi = Math.min(p.x1, plotW) - 8;
    const gx = w > 24 && lo <= hi ? Math.min(hi, Math.max(lo, p.gx)) : p.gx;
    const hx0 = Math.min(p.x0, p.gx - 12), hx1 = Math.max(p.x1, p.gx + 12);
    const who = m.name(lanes[li].person);
    return (
      <g key={`${e.id}:${li}`}
        className={`mark k-${d.kind} ${e.id === eventId ? 'selected' : ''} ${e.ownerKind === 'family' ? 'fam' : ''}`}
        tabIndex={0} role="button" data-hl-event={e.id} data-hl-place={e.place?.id}
        aria-label={`${m.event(e)}, ${who}, ${m.date(d)}${e.place ? `, ${m.place(e.place.raw)}` : ''}. ${e.citations.length} source(s).`}
        onClick={() => onEvent(e.id)}
        onKeyDown={(k) => (k.key === 'Enter' || k.key === ' ') && (k.preventDefault(), k.stopPropagation(), onEvent(e.id))}
        onMouseEnter={(ev) => { tipRef.current?.show({ e, li }, ev.clientX, ev.clientY); setHover(link); }}
        onMouseLeave={() => { tipRef.current?.hide(); setHover(null); }}
        onFocus={(ev) => { const r = (ev.currentTarget as Element).getBoundingClientRect(); tipRef.current?.show({ e, li }, r.x + r.width / 2, r.bottom - 8); setHover(link); }}
        onBlur={() => { tipRef.current?.hide(); setHover(null); }}>
        <rect x={hx0} y={top} width={hx1 - hx0} height={ROW_H} rx={5} className="tl-hit" />
        <Band p={p} d={d} gy={gy} by={by} bh={bh} />
        <Glyph group={groupOf(e.tag)} cx={gx} cy={gy} />
      </g>
    );
  };

  const unaligned = mode === 'age' ? shifts.filter((s) => s === null).length : 0;

  return (
    <div className="timeline-view" ref={rootRef}>
      <div className="toolbar" role="toolbar" aria-label="Timeline controls">
        <label className="check"><input type="checkbox" checked={relatives} onChange={(e) => setRelatives(e.target.checked)} /> Parents, partners and children</label>
        <label className="check"><input type="checkbox" checked={duringLife} onChange={(e) => setDuringLife(e.target.checked)} disabled={!lifeBounds} /> Only family events during {m.name(focus)}'s life{!lifeBounds ? ' (birth date unknown)' : ''}</label>
        <ComparePicker datasetId={datasetId} exclude={new Set(lanes.map((l) => l.personId))} remaining={MAX_COMPARE - compared.length} onAdd={(p) => setCompare((c) => (c.some((q) => q.id === p.id) ? c : [...c, p]))} />
        <div className="tl-seg" role="radiogroup" aria-label="Horizontal axis">
          <button role="radio" aria-checked={mode === 'calendar'} onClick={() => changeMode('calendar')}>Calendar years</button>
          <button role="radio" aria-checked={mode === 'age'} onClick={() => changeMode('age')}>Age</button>
        </div>
        <div className="spacer" />
        <div className="btn-group">
          <button className="btn btn-icon" onClick={() => zoomBy(1 / 1.5)} aria-label="Zoom out" title="Zoom out"><MagnifyingGlassMinus aria-hidden /></button>
          <button className="btn btn-icon" onClick={() => zoomBy(1.5)} aria-label="Zoom in" title="Zoom in"><MagnifyingGlassPlus aria-hidden /></button>
        </div>
        <button className="btn" onClick={resetZoom}><ArrowCounterClockwise aria-hidden /> Reset zoom</button>
      </div>
      {compared.length > 0 && (
        <div className="tl-chips" role="group" aria-label="Compared people">
          <span className="legend-title">Comparing</span>
          {compared.map((p) => (
            <span key={p.id} className="tl-chip" title={m.name(p)}>
              <span className="tl-chip-name">{m.name(p)}</span>
              <button className="icon-btn" onClick={() => setCompare((c) => c.filter((q) => q.id !== p.id))} aria-label={`Remove ${m.name(p)} from the comparison`}><X aria-hidden /></button>
            </span>
          ))}
          {compared.length > 1 && <button className="link" onClick={() => setCompare([])}>Remove all</button>}
        </div>
      )}
      {duringLife && lifeBounds && lifeBounds[1] === null && <p className="callout small">No death date is recorded, so “during this life” has no end bound.</p>}
      {mode === 'age' && (
        <p className="callout small">
          Each lane is measured from that person's recorded birth. An approximate or range birth is aligned on its midpoint and keeps its band.
          {unaligned > 0 && ` ${unaligned} ${unaligned === 1 ? 'lane has' : 'lanes have'} no bounded birth date and ${unaligned === 1 ? 'is' : 'are'} not aligned.`} The year filter shared with the map is unchanged while this mode is on.
        </p>
      )}
      <div ref={wrapRef} className="timeline-wrap">
        <svg ref={svgRef} width={width} height={height} className="timeline" role="group" tabIndex={0}
          aria-label={`Life timeline by ${mode === 'age' ? 'age' : 'calendar year'}. Arrow keys pan, plus and minus zoom.`}
          onKeyDown={onSvgKey} onPointerMove={onPointer} onPointerLeave={() => crossFn.current(null)}>
          <defs>
            <BandDefs />
            <clipPath id="plot-clip"><rect x={0} y={0} width={plotW} height={height} /></clipPath>
          </defs>
          {lanes.map((l, i) => <rect key={l.personId} x={0} y={laneTop[i]} width={width} height={laneH[i]} className={i % 2 ? 'lane alt' : 'lane'} data-hl-person={l.personId} />)}
          <line x1={0} x2={width} y1={AXIS_H - 0.5} y2={AXIS_H - 0.5} className="tick" />
          <g transform={`translate(${LABEL_W},0)`} clipPath="url(#plot-clip)">
            {/* The shared year window is drawn only when it is narrower than the view; otherwise it would tint everything. */}
            {mode === 'calendar' && years && (x(years[0]) > 1 || x(years[1]) < plotW - 1) && <rect x={x(years[0])} y={AXIS_H} width={Math.max(0, x(years[1]) - x(years[0]))} height={height - AXIS_H} className="year-window" />}
            {minors.map((y) => <line key={`m${y}`} x1={x(y)} x2={x(y)} y1={AXIS_H - 4} y2={height} className="tick tl-minor" />)}
            {majors.map((y) => <g key={y}><line x1={x(y)} x2={x(y)} y1={AXIS_H - 8} y2={height} className="tick" /><text x={x(y) + 4} y={AXIS_H - 11} className="tick-label">{y}</text></g>)}
            {lanes.map((l, i) => {
              const b = l.person.birth, dth = l.person.death, s = shifts[i];
              if (s === null) {
                return <text key={l.personId} x={12} y={laneTop[i] + laneH[i] / 2 + 4} className="tl-note">
                  {b && (b.lo != null || b.hi != null) ? 'birth date open-ended, not aligned' : 'birth date unknown, not aligned'}{skipped[i] ? ` (${skipped[i]} ${skipped[i] === 1 ? 'event' : 'events'} not plotted)` : ''}
                </text>;
              }
              if (b?.lo == null && b?.hi == null) return null;
              const x0 = x((b.lo ?? b.hi!) - s), x1 = dth?.hi != null ? x(dth.hi - s) : x((b.hi ?? b.lo!) + 80 - s);
              return <rect key={l.personId} x={x0} y={laneTop[i] + laneH[i] - 8} width={Math.max(0, x1 - x0)} height={3} rx={1.5} className={dth?.hi != null ? 'lifeline' : 'lifeline open'}><title>{dth?.hi != null ? 'Recorded lifespan' : 'No death date recorded: the line fades out, it does not mean the person was living'}</title></rect>;
            })}
            {plots.map(mark)}
            <g ref={crossRef} className="tl-cross" style={{ display: 'none' }} aria-hidden="true">
              <line x1={0} x2={0} y1={AXIS_H - 8} y2={height} />
              <g><rect x={-22} y={3} width={44} height={18} rx={4} /><text x={0} y={16} /></g>
            </g>
          </g>
        </svg>
        <div className="tl-labels" style={{ width: LABEL_W, height }}>
          <div className="tl-axis-title" style={{ height: AXIS_H }}>{mode === 'age' ? 'Age in years' : 'Calendar year'}</div>
          {lanes.map((l, i) => {
            const name = m.name(l.person);
            return (
              <div key={l.personId} className={`tl-label ${i % 2 ? 'alt' : ''} ${shifts[i] === null ? 'off' : ''}`} style={{ top: laneTop[i], height: laneH[i] }} data-hl-person={l.personId}
                onPointerEnter={() => setHover({ source: 'timeline', personIds: [l.personId] })} onPointerLeave={() => setHover(null)}>
                <span className="tl-label-text" title={`${name} (${l.relation})`}>
                  <span className="tl-label-name">{name}</span>
                  <span className="tl-label-rel">{l.relation}</span>
                </span>
                {l.relation === 'compared' && <button className="icon-btn" onClick={() => setCompare((c) => c.filter((q) => q.id !== l.personId))} aria-label={`Remove ${name} from the comparison`}><X aria-hidden /></button>}
              </div>
            );
          })}
        </div>
        <Tip ref={tipRef}>{({ e, li }) => (
          <>
            <strong>{m.event(e)}</strong>
            <div className="muted">{GROUP_LABEL[groupOf(e.tag)]}, {m.name(lanes[li]?.person)}</div>
            <div className="num">{m.date(e.date)}{KIND_TEXT[e.date!.kind] ? ` (${KIND_TEXT[e.date!.kind]})` : ''}</div>
            {lanes[li] && ageText(e, li) && <div>{ageText(e, li)}</div>}
            {e.place && <div>{m.place(e.place.raw)}</div>}
            <div className="muted">{e.citations.length ? `${e.citations.length} citation(s): click for evidence` : 'No citation. Click to inspect.'}</div>
          </>
        )}</Tip>
      </div>
      <p className="muted small tl-hint">Scroll to zoom, drag to pan. {mode === 'calendar' ? 'The visible years also filter the map.' : 'Ages are calculated, not recorded.'}</p>
      <div className="legend tl-legend" aria-label="Timeline legend">
        <div className="tl-legend-row">
          <span className="legend-title">Shape: event type</span>
          {EVENT_GROUPS.map((g) => <span key={g.id} className="lg-item"><svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true"><Glyph group={g.id} /></svg>{g.label}</span>)}
        </div>
        <div className="tl-legend-row">
          <span className="legend-title">Band beneath: date certainty</span>
          <span className="lg-item"><svg width="8" height="14" aria-hidden="true"><line x1="4" x2="4" y1="1" y2="13" className="tl-pin" /></svg>day or month known</span>
          <span className="lg-item"><svg width="16" height="14" aria-hidden="true"><rect x="1" y="3" width="14" height="8" rx="1" className="tl-bar" /></svg>year known (spans the year)</span>
          <span className="lg-item"><svg width="30" height="14" aria-hidden="true"><rect x="1" y="3" width="28" height="8" rx="4" fill="url(#fuzz)" /></svg>approximate</span>
          <span className="lg-item"><svg width="30" height="14" aria-hidden="true"><rect x="1" y="3" width="28" height="8" rx="2" fill="url(#hatch-t)" className="tl-range" /></svg>somewhere in a range</span>
          <span className="lg-item"><svg width="30" height="14" aria-hidden="true"><rect x="1" y="3" width="28" height="8" rx="2" className="tl-period" /></svg>lasted over a period</span>
          <span className="lg-item"><CaretLeft size={11} weight="bold" aria-hidden /><CaretRight size={11} weight="bold" aria-hidden />before or after a date (open end)</span>
          <span className="lg-item"><svg width="16" height="14" aria-hidden="true"><rect x="1" y="3" width="14" height="8" rx="1" className="tl-bar tl-fam" /></svg>accent: recorded on a family, shown in each partner's lane</span>
        </div>
      </div>
      {data.undated.length > 0 && (
        <div className="undated"><span className="legend-title">Not placed on the axis</span>
          {data.undated.map((e) => <button key={e.id} className="btn btn-sm" onClick={() => onEvent(e.id)}>{e.label}: {m.date(e.date)}</button>)}
        </div>
      )}
      <details className="event-table">
        <summary>Event list ({events.length})</summary>
        <table>
          <thead><tr><th scope="col">Date</th><th scope="col">Event</th><th scope="col">Type</th><th scope="col">Who</th><th scope="col">Place</th><th scope="col">Sources</th></tr></thead>
          <tbody>{events.map((e) => (
            <tr key={e.id} className={e.id === eventId ? 'selected' : ''} data-hl-event={e.id} data-hl-place={e.place?.id} data-hl-person={idList(e.personIds)}>
              <td className="num">{m.date(e.date)}</td>
              <td><button className="link" onClick={() => onEvent(e.id)}>{m.event(e)}</button></td>
              <td>{GROUP_LABEL[groupOf(e.tag)]}</td>
              <td>{e.personIds.map((pid) => m.name(lanes.find((l) => l.personId === pid)?.person)).join(', ')}</td>
              <td>{m.place(e.place?.raw)}</td><td className="num">{e.citations.length}</td>
            </tr>
          ))}</tbody>
        </table>
      </details>
    </div>
  );
}
