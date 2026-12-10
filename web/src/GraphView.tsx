// Family graph with three layouts over the same /api/graph data.
// Hourglass and Descendants: layered (Sugiyama-style via dagre), one row per generation and a small
// "union" node per family record between partners and children. Each person is drawn exactly once,
// so a repeated ancestor gets several incoming lines and a badge rather than a duplicate card.
// Ancestors fan: a radial pedigree chart (see graph/FanChart.tsx).
// Hover and focus highlights (the lineage trace, and the linked highlight from other views) are classes
// set on the rendered nodes, not React state, so pointing at a card never re-renders the graph.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type SVGProps } from 'react';
import { select } from 'd3-selection';
import { zoom as d3zoom, zoomIdentity, zoomTransform, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { ArrowCounterClockwise, CaretDown, CaretRight, CaretUp, CornersIn, DownloadSimple, ListBullets, MagnifyingGlassMinus, MagnifyingGlassPlus, ShareNetwork, TreeStructure } from '@phosphor-icons/react';
import { api, qs, type GraphData } from './api.ts';
import { useMask, useOutputMask } from './privacy.tsx';
import { csvFileName, peopleCsv } from './share/csv.ts';
import { ShareDialog } from './share/ShareDialog.tsx';
import { FanChart, FanDetail, type FanDetailHandle } from './graph/FanChart.tsx';
import { paintLinked, useHoverLink } from './shell/hover.tsx';
import { NODE_H, NODE_W, buildIndex, descendantSubset, fanBounds, fanLineage, fanNeighbour, fanSlots, generationRows, layeredLayout, layeredNeighbour, lineage, linkKey, type Dir, type LayoutKind } from './graph/model.ts';
import './graph/graph.css';

const PEDIGREES = ['birth', 'adopted', 'foster', 'step', 'unspecified', 'other', 'sealing'] as const;
export const EDGE_STYLE: Record<string, { dash: string; label: string; cls: string }> = {
  birth: { dash: '', label: 'birth', cls: 'e-birth' },
  unspecified: { dash: '', label: 'type not stated', cls: 'e-unspecified' },
  adopted: { dash: '7 4', label: 'adopted', cls: 'e-adopted' },
  foster: { dash: '9 3 2 3', label: 'foster', cls: 'e-foster' },
  step: { dash: '2 4', label: 'step', cls: 'e-step' },
  sealing: { dash: '1 3', label: 'sealing', cls: 'e-other' },
  other: { dash: '1 3', label: 'other', cls: 'e-other' },
  mixed: { dash: '12 3 2 3', label: 'differs by parent', cls: 'e-mixed' },
};
const LAYOUTS: [LayoutKind, string, string][] = [
  ['hourglass', 'Hourglass', 'Ancestors above, descendants below'],
  ['fan', 'Ancestors fan', 'Radial pedigree chart of ancestors'],
  ['descendants', 'Descendants', 'Descendants only, top down'],
];
const LAYOUT_KEY = 'recordsift.graphLayout';
const ARROWS: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
const ROW_GUTTER = 136; // screen px kept clear on the left for generation markers
const storedLayout = (): LayoutKind => {
  try { const v = localStorage.getItem(LAYOUT_KEY); return LAYOUTS.some(([k]) => k === v) ? (v as LayoutKind) : 'hourglass'; } catch { return 'hourglass'; }
};

export function GraphView({ focusId, onSelect }: { focusId: string; onSelect: (id: string) => void }) {
  const m = useMask();
  const [kind, setKind] = useState<LayoutKind>(storedLayout);
  const [up, setUp] = useState(2);
  const [down, setDown] = useState(2);
  const [expand, setExpand] = useState<string[]>([]);
  const [peds, setPeds] = useState<string[]>([...PEDIGREES]);
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asList, setAsList] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [find, setFind] = useState('');
  const [active, setActive] = useState<string | null>(null); // roving tab stop
  const [labelScale, setLabelScale] = useState(1); // fan text scale, stepped from the zoom level
  const rootRef = useRef<HTMLDivElement>(null);
  const hotRef = useRef<{ pointer: string | null; kb: string | null }>({ pointer: null, kb: null });
  const detailRef = useRef<FanDetailHandle>(null);
  const domIndex = useRef<Map<string, Element[]> | null>(null); // lineage targets by key, rebuilt after each render
  const litRef = useRef(new Set<Element>());
  const paintQueued = useRef(false);
  const paintRef = useRef(() => {});
  const scaleRef = useRef(1);
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const svgRef = useRef<SVGSVGElement>(null);
  const gRef = useRef<SVGGElement>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const glideTimer = useRef(0);
  const fitted = useRef(false);

  // The fan needs ancestors only and the descendants tree needs descendants only, so each asks
  // the server for just that and keeps the node budget for what it draws.
  const reqUp = kind === 'descendants' ? 0 : kind === 'fan' ? Math.max(1, up) : up;
  const reqDown = kind === 'fan' ? 0 : down;

  useEffect(() => { setExpand([]); setActive(null); }, [focusId]);
  useEffect(() => {
    let live = true;
    setError(null);
    api<GraphData>(`/api/graph?${qs({ focus: focusId, up: reqUp, down: reqDown, expand, pedigrees: peds.length === PEDIGREES.length ? undefined : peds })}`)
      .then((d) => live && setData(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [focusId, reqUp, reqDown, expand, peds]);

  const chooseLayout = (k: LayoutKind) => {
    setKind(k); setActive(null); hotRef.current = { pointer: null, kb: null }; detailRef.current?.hide();
    try { localStorage.setItem(LAYOUT_KEY, k); } catch { /* storage unavailable: the choice lasts for this visit */ }
  };

  const view = useMemo(() => {
    if (!data) return null;
    if (kind === 'fan') {
      const ix = buildIndex(data.unions);
      const depth = Math.min(6, data.limits.up);
      const slots = fanSlots(data, ix, depth);
      const ids = new Set(slots.flatMap((s) => (s.node ? [s.node.id] : [])));
      return { kind, slots, people: data.nodes.filter((n) => ids.has(n.id)), bounds: fanBounds(depth), gutter: 0 } as const;
    }
    const sub = kind === 'descendants' ? descendantSubset(data) : { nodes: data.nodes, unions: data.unions };
    const lay = layeredLayout(sub.nodes, sub.unions);
    return { kind, ...sub, people: sub.nodes, ix: buildIndex(sub.unions), lay, rows: generationRows(lay, sub.nodes), bounds: lay.bounds, gutter: ROW_GUTTER } as const;
  }, [data, kind]);

  // ---------- viewport
  const applyTransform = (t: ZoomTransform) => {
    if (gRef.current) gRef.current.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.k})`;
    svgRef.current?.querySelectorAll<SVGTextElement>('.row-mark').forEach((el) => { el.style.transform = `translate(12px, ${t.y + t.k * Number(el.dataset.y)}px)`; });
    // Zoomed out, fan text is drawn larger (in steps) and each segment shows less, instead of shrinking past legibility.
    const step = kindRef.current === 'fan' ? Math.min(2.4, Math.max(1, Math.round(5 / t.k) / 5)) : 1;
    if (step !== scaleRef.current) { scaleRef.current = step; setLabelScale(step); }
  };
  /** Lets the next programmatic move ease instead of jumping. Dragging and wheel zoom stay direct. */
  const glide = () => {
    const svg = svgRef.current;
    if (!svg) return;
    svg.classList.add('gliding');
    window.clearTimeout(glideTimer.current);
    glideTimer.current = window.setTimeout(() => svg.classList.remove('gliding'), 260);
  };
  const fit = (instant = false) => {
    const svg = svgRef.current, z = zoomRef.current;
    if (!svg || !z || !view) return;
    const { width: W, height: H } = svg.getBoundingClientRect();
    const b = view.bounds, w = Math.max(120, W - view.gutter);
    const k = Math.min(1.4, Math.max(0.15, Math.min(w / b.width, H / b.height) * 0.95));
    const t = zoomIdentity.translate(view.gutter + (w - b.width * k) / 2 - b.x * k, (H - b.height * k) / 2 - b.y * k).scale(k);
    if (!instant) glide();
    select(svg).call(z.transform as any, t);
  };
  /** Pans just enough to bring an element fully inside the graph viewport. */
  const reveal = (el: Element) => {
    const svg = svgRef.current, z = zoomRef.current;
    if (!svg || !z) return;
    const r = el.getBoundingClientRect(), s = svg.getBoundingClientRect(), pad = 28;
    const left = s.left + pad + (view?.gutter ?? 0);
    const dx = r.left < left ? left - r.left : r.right > s.right - pad ? s.right - pad - r.right : 0;
    const dy = r.top < s.top + pad ? s.top + pad - r.top : r.bottom > s.bottom - pad ? s.bottom - pad - r.bottom : 0;
    if (!dx && !dy) return;
    const k = zoomTransform(svg).k;
    glide();
    select(svg).call(z.translateBy as any, dx / k, dy / k);
  };
  const elFor = (key: string) => svgRef.current?.querySelector<SVGGElement>(`[data-key="${CSS.escape(key)}"]`) ?? null;
  const focusKey = (key: string) => { const el = elFor(key); if (!el) return; el.focus({ preventScroll: true }); reveal(el); };

  useEffect(() => {
    if (!svgRef.current || asList) return;
    const z = d3zoom<SVGSVGElement, unknown>().scaleExtent([0.1, 3]).on('zoom', (e) => applyTransform(e.transform));
    zoomRef.current = z;
    fitted.current = false;
    select(svgRef.current).call(z).on('dblclick.zoom', null);
    return () => window.clearTimeout(glideTimer.current);
  }, [asList]);
  useEffect(() => { if (view && !asList) { fit(!fitted.current); fitted.current = true; } }, [view, asList]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomBy = (f: number) => { if (svgRef.current && zoomRef.current) { glide(); select(svgRef.current).call(zoomRef.current.scaleBy as any, f); } };
  const people = view?.people ?? [];
  const matches = useMemo(() => (find.trim() ? people.filter((n) => m.name(n).toLowerCase().includes(find.trim().toLowerCase())) : []), [find, people, m]);
  const hits = useMemo(() => new Set(matches.map((n) => n.id)), [matches]);
  const keyOf = (personId: string) => (view?.kind === 'fan' ? view.slots.find((s) => s.node?.id === personId)?.key ?? null : personId);
  const findFirst = () => { const key = matches[0] && keyOf(matches[0].id); if (key) { setActive(key); focusKey(key); } };

  // ---------- lineage highlighting and keyboard
  /** Marks the line from the pointed-at (or keyboard-focused) person to the selected person. No React state involved. */
  const paintLineage = () => {
    const svg = svgRef.current;
    if (!svg) return;
    const hot = hotRef.current.pointer ?? hotRef.current.kb;
    let keys: Set<string> | null = null, unions: Set<string> | undefined, links: Set<string> | undefined;
    if (view && hot) {
      if (view.kind === 'fan') keys = fanLineage(view.slots, hot);
      else if (view.lay.pos.has(hot)) { const l = lineage(view.unions, view.ix, focusId, hot); if (l) { keys = l.people; unions = l.unions; links = l.links; } }
    }
    const next = new Set<Element>();
    if (keys) {
    // Look the elements up through an index built once per render, so a hover touches only the line it lights.
    const ix = (domIndex.current ??= (() => {
      const map = new Map<string, Element[]>();
      svg.querySelectorAll<SVGElement>('[data-key], [data-union], [data-link]').forEach((el) => {
        const d = el.dataset, k = d.key ? `k:${d.key}` : d.union ? `u:${d.union}` : `l:${d.link}`;
        (map.get(k) ?? map.set(k, []).get(k)!).push(el);
      });
      return map;
    })());
    const light = (prefix: string, ids: Set<string> | undefined) => ids?.forEach((id) => ix.get(prefix + id)?.forEach((el) => next.add(el)));
    light('k:', keys); light('u:', unions); light('l:', links);
    }
    // Change only what differs from the last paint, so the browser restyles a handful of nodes, not the whole graph.
    if (svg.classList.contains('lineage-on') !== !!keys) svg.classList.toggle('lineage-on', !!keys);
    for (const el of litRef.current) if (!next.has(el)) el.classList.remove('on-line');
    for (const el of next) if (!litRef.current.has(el)) el.classList.add('on-line');
    litRef.current = next;
  };
  /** Moving from one card to the next fires leave then enter in the same turn: paint once, after both. */
  const paintSoon = () => {
    if (paintQueued.current) return;
    paintQueued.current = true;
    queueMicrotask(() => { paintQueued.current = false; paintRef.current(); });
  };
  paintRef.current = paintLineage;
  // React rewrites class attributes when a card's own classes change, so both highlights are re-applied after each render.
  useLayoutEffect(() => { domIndex.current = null; svgRef.current?.querySelectorAll('.on-line').forEach((el) => el.classList.remove('on-line')); litRef.current = new Set(); paintLineage(); });
  const { set: setHover } = useHoverLink('graph', (h) => paintLinked(rootRef.current, h, { event: false, place: false }));

  const homeKey = view?.kind === 'fan' ? 'f' : focusId;
  const hasKey = (k: string | null) => !!k && !!view && (view.kind === 'fan' ? view.slots.some((s) => s.key === k && s.node) : view.lay.pos.has(k));
  const tabStop = hasKey(active) ? active : homeKey;
  const neighbour = (key: string, dir: Dir) => (!view ? null : view.kind === 'fan' ? fanNeighbour(view.slots, key, dir) : layeredNeighbour(view.lay, view.nodes, view.ix, key, dir));
  const onCardKey = (e: KeyboardEvent<SVGGElement>, key: string, personId: string) => {
    if (e.target !== e.currentTarget) return; // keys pressed on an expand button inside the card
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(personId); return; }
    const next = ARROWS[e.key] ? neighbour(key, ARROWS[e.key]) : e.key === 'Home' ? homeKey : undefined;
    if (next === undefined) return;
    e.preventDefault(); // arrows never scroll the page while a card has focus
    if (next) { setActive(next); focusKey(next); }
  };
  /** Shared behaviour for every person card or fan segment. */
  const bind = useCallback((key: string, personId: string): SVGProps<SVGGElement> & { 'data-key': string; 'data-hl-person': string } => ({
    'data-key': key,
    'data-hl-person': personId,
    tabIndex: key === tabStop ? 0 : -1,
    onClick: () => { setActive(key); selectRef.current(personId); },
    onKeyDown: (e) => onCardKey(e, key, personId),
    onPointerEnter: (e) => {
      hotRef.current.pointer = key; paintSoon();
      setHover({ source: 'graph', personIds: [personId] });
      detailRef.current?.show(key, e.clientX, e.clientY);
    },
    onPointerLeave: () => { hotRef.current.pointer = null; paintSoon(); setHover(null); detailRef.current?.hide(); },
    onFocus: (e) => {
      if (e.target !== e.currentTarget) return;
      setActive(key);
      if (!e.currentTarget.matches(':focus-visible')) return;
      hotRef.current.kb = key; paintSoon();
      setHover({ source: 'graph', personIds: [personId] });
      const r = e.currentTarget.getBoundingClientRect();
      detailRef.current?.show(key, r.x + r.width / 2, r.y + r.height / 2);
    },
    onBlur: () => { hotRef.current.kb = null; paintSoon(); setHover(null); detailRef.current?.hide(); },
  }), [tabStop, view, focusId]); // eslint-disable-line react-hooks/exhaustive-deps
  const expandFrom = (id: string) => { setExpand([...expand, id]); elFor(id)?.focus({ preventScroll: true }); };

  // Exports use the output mask: possibly-living people are hidden unless protection is turned off.
  const out = useOutputMask(people);
  const exportCsv = () => {
    if (!data) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([peopleCsv(people, out)], { type: 'text/csv' }));
    a.download = csvFileName(out);
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const csvNote = out.mode === 'all' ? ' (masked)' : out.mode === 'living' ? ' (living people hidden)' : '';

  const layoutName = LAYOUTS.find(([k]) => k === kind)![1];
  const svgLabel = kind === 'fan'
    ? 'Ancestors fan chart. Tab to enter, arrow keys to move between people, Enter to open one.'
    : `Family graph, ${layoutName.toLowerCase()} layout. Tab to enter, arrow keys to move between people, Enter to open one.`;

  return (
    <div className="graph-view" ref={rootRef}>
      <div className="toolbar" role="toolbar" aria-label="Graph controls">
        <div className="btn-group layout-switch" role="group" aria-label="Layout">
          {LAYOUTS.map(([k, label, hint]) => <button key={k} className="btn" aria-pressed={kind === k} title={hint} onClick={() => chooseLayout(k)}>{label}</button>)}
        </div>
        <label className="inline-field" title={kind === 'descendants' ? 'The Descendants layout does not draw ancestors' : undefined}>Ancestors <select value={kind === 'fan' ? reqUp : up} disabled={kind === 'descendants'} onChange={(e) => setUp(+e.target.value)}>{[0, 1, 2, 3, 4, 5, 6].filter((n) => kind !== 'fan' || n > 0).map((n) => <option key={n}>{n}</option>)}</select></label>
        <label className="inline-field" title={kind === 'fan' ? 'The Ancestors fan does not draw descendants' : undefined}>Descendants <select value={down} disabled={kind === 'fan'} onChange={(e) => setDown(+e.target.value)}>{[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></label>
        <details className="pop">
          <summary className="btn"><CaretRight className="disclosure" aria-hidden /> Relationship types <span className="num muted">{peds.length}/{PEDIGREES.length}</span></summary>
          <div className="pop-body">
            {PEDIGREES.map((p) => <label key={p} className="check"><input type="checkbox" checked={peds.includes(p)} onChange={(e) => setPeds(e.target.checked ? [...peds, p] : peds.filter((x) => x !== p))} /> {EDGE_STYLE[p].label}</label>)}
          </div>
        </details>
        {!asList && <>
          <div className="btn-group" role="group" aria-label="Zoom">
            <button className="btn btn-icon" onClick={() => fit()} aria-label="Fit to view" title="Fit to view"><CornersIn aria-hidden /></button>
            <button className="btn btn-icon" onClick={() => zoomBy(1.25)} aria-label="Zoom in" title="Zoom in"><MagnifyingGlassPlus aria-hidden /></button>
            <button className="btn btn-icon" onClick={() => zoomBy(0.8)} aria-label="Zoom out" title="Zoom out"><MagnifyingGlassMinus aria-hidden /></button>
            <button className="btn btn-icon" onClick={() => { setExpand([]); setUp(2); setDown(2); setPeds([...PEDIGREES]); }} aria-label="Reset graph" title="Reset depth, filters and expanded branches"><ArrowCounterClockwise aria-hidden /></button>
          </div>
          <label className="inline-field find"><span className="sr-only">Find in graph</span><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find in graph…" onKeyDown={(e) => e.key === 'Enter' && findFirst()} /></label>
        </>}
        <div className="spacer" />
        <button className="btn" onClick={() => setShareOpen(true)} aria-haspopup="dialog"><ShareNetwork aria-hidden /> Share…</button>
        <button className="btn" onClick={() => setAsList(!asList)} aria-pressed={asList}>{asList ? <><TreeStructure aria-hidden /> Show graph</> : <><ListBullets aria-hidden /> Show as list</>}</button>
      </div>
      {error && <div className="callout callout-error" role="alert">{error}</div>}
      {data?.truncated && <div className="callout small">Showing the first {data.limits.maxNodes} people. Lower the depth or expand individual branches to see others.</div>}

      {asList ? (
        <div className="list-alt">
          <div className="row between"><p className="small muted"><span className="num">{people.length}</span> people in this view ({layoutName}). Generation 0 is the selected person; negative numbers are ancestors.</p><button className="btn" onClick={exportCsv}><DownloadSimple aria-hidden /> Export CSV{csvNote}</button></div>
          <table>
            <thead><tr><th scope="col">Name</th><th scope="col">Birth</th><th scope="col">Death</th><th scope="col">Generation</th><th scope="col">Not shown</th></tr></thead>
            <tbody>
              {people.slice().sort((a, b) => a.generation - b.generation).map((n) => (
                <tr key={n.id} className={n.focus ? 'focus' : ''} data-hl-person={n.id}>
                  <td><button className="link" onClick={() => onSelect(n.id)}>{m.name(n)}</button>{n.repeatedAncestorLines > 0 && <span className="tag">in {n.repeatedAncestorLines} lines</span>}</td>
                  <td className="num">{m.date(n.birth)}</td><td className="num">{n.death ? m.date(n.death) : <span className="muted">not recorded</span>}</td><td className="num">{n.generation}</td>
                  <td>{[n.hiddenParents && `${n.hiddenParents} parent links`, n.hiddenChildren && `${n.hiddenChildren} children`].filter(Boolean).join(', ') || ''}
                    {(n.hiddenParents > 0 || n.hiddenChildren > 0) && <> <button className="link" onClick={() => setExpand([...expand, n.id])}>expand</button></>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="graph-wrap">
          <svg ref={svgRef} className="graph" role="group" aria-label={svgLabel}>
            <defs>
              <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" className="hatch-line" /></pattern>
            </defs>
            <g ref={gRef} className="viewport">
              {view?.kind === 'fan' && <FanChart slots={view.slots} m={m} filtered={peds.length !== PEDIGREES.length} hits={hits} scale={labelScale} bind={bind} />}
              {view && view.kind !== 'fan' && <>
                <g className="edges" key={`${view.kind}:${view.nodes.length}:${view.bounds.width}x${view.bounds.height}`}>
                  {view.unions.map((u) => {
                    const c0 = view.lay.pos.get(u.id)!;
                    return (
                      <g key={u.id}>
                        {u.partners.map((pid) => { const p = view.lay.pos.get(pid); return p && <path key={pid} className="e-partner dimmable" data-link={linkKey(pid, u.id)} d={`M${p.x},${p.y + NODE_H / 2} C${p.x},${c0.y} ${p.x},${c0.y} ${c0.x},${c0.y}`} />; })}
                        {u.children.map((c) => {
                          const p = view.lay.pos.get(c.id);
                          if (!p) return null;
                          const key = c.pedigree.startsWith('mixed') ? 'mixed' : c.pedigree;
                          const st = EDGE_STYLE[key] ?? EDGE_STYLE.other;
                          const midY = (c0.y + p.y - NODE_H / 2) / 2;
                          const link = linkKey(c.id, u.id);
                          return (
                            <g key={c.id}>
                              <path className={`edge dimmable ${st.cls}`} data-link={link} strokeDasharray={st.dash} d={`M${c0.x},${c0.y} V${midY} H${p.x} V${p.y - NODE_H / 2}`}><title>{c.pedigree}</title></path>
                              {key !== 'birth' && key !== 'unspecified' && <text className="edge-label dimmable" data-link={link} x={p.x + 5} y={p.y - NODE_H / 2 - 6}>{key === 'mixed' ? c.pedigree.replace('mixed: ', '') : st.label}</text>}
                            </g>
                          );
                        })}
                        <circle className="union dimmable" data-union={u.id} cx={c0.x} cy={c0.y} r={5}><title>Family record {m.on ? '' : u.xref}{u.marriage ? `, married ${m.dateLabel(u.marriage)}` : ''}</title></circle>
                        {u.marriage && <text className="union-label dimmable" data-union={u.id} x={c0.x + 9} y={c0.y + 3.5}>m. {m.dateLabel(u.marriage)}</text>}
                      </g>
                    );
                  })}
                </g>
                {view.nodes.map((n) => {
                  const p = view.lay.pos.get(n.id)!;
                  return (
                    <g key={n.id} className={`node dimmable ${n.focus ? 'focus' : ''} ${hits.has(n.id) ? 'hit' : ''}`} style={{ transform: `translate(${p.x - NODE_W / 2}px, ${p.y - NODE_H / 2}px)` }}
                      role="button" aria-label={`${m.name(n)}, ${m.life(n)}${n.focus ? ', selected person' : ''}${n.repeatedAncestorLines ? `, appears in ${n.repeatedAncestorLines} lines of descent` : ''}`}
                      {...bind(n.id, n.id)}>
                      <rect width={NODE_W} height={NODE_H} rx={8} className="card" />
                      {n.focus && <text x={1} y={-6} className="focus-caption">Selected person</text>}
                      <text x={12} y={24} className="n-name">{trim(m.name(n), 23)}</text>
                      <text x={12} y={42} className="n-life">{`${m.short(n.birth)} to ${n.death ? m.short(n.death) : '?'}`}</text>
                      {n.repeatedAncestorLines > 0 && <g transform={`translate(${NODE_W - 58},${NODE_H - 25})`}><rect width={48} height={16} rx={4} className="repeat-badge" /><text x={24} y={11.5} textAnchor="middle" className="badge-text">{n.repeatedAncestorLines} lines</text><title>Same person, reached through {n.repeatedAncestorLines} lines of descent</title></g>}
                      {view.kind === 'hourglass' && n.hiddenParents > 0 && <ExpandBtn x={NODE_W / 2} y={0} label={`Show ${n.hiddenParents} more parent link(s) of ${m.name(n)}`} onClick={() => expandFrom(n.id)} tab={n.id === tabStop} up />}
                      {(n.hiddenChildren > 0 || n.hiddenPartners > 0) && <ExpandBtn x={NODE_W / 2} y={NODE_H} label={`Show ${n.hiddenChildren} children and ${n.hiddenPartners} partners of ${m.name(n)}`} onClick={() => expandFrom(n.id)} tab={n.id === tabStop} />}
                    </g>
                  );
                })}
              </>}
            </g>
            {view && view.kind !== 'fan' && <g className="row-marks" aria-hidden="true">
              <rect className="row-gutter" x={0} y={0} width={ROW_GUTTER - 8} height="100%" />
              <line className="row-rule" x1={ROW_GUTTER - 8} y1={0} x2={ROW_GUTTER - 8} y2="100%" />
              {view.rows.map((r) => <text key={r.generation} className="row-mark" data-y={r.y} dominantBaseline="middle">{r.label}</text>)}
            </g>}
          </svg>
          {view?.kind === 'fan' && <FanDetail ref={detailRef} slots={view.slots} m={m} />}
          <Legend kind={kind} />
        </div>
      )}
      {shareOpen && <ShareDialog focusId={focusId} onClose={() => setShareOpen(false)} />}
    </div>
  );
}

const trim = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function ExpandBtn({ x, y, label, onClick, tab, up = false }: { x: number; y: number; label: string; onClick: () => void; tab: boolean; up?: boolean }) {
  const Icon = up ? CaretUp : CaretDown;
  return (
    <g className="expand" transform={`translate(${x},${y})`} tabIndex={tab ? 0 : -1} role="button" aria-label={label}
      onClick={(e) => { e.stopPropagation(); onClick(); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onClick(); } }}>
      <circle r={12} className="hit" /><circle r={8} /><Icon x={-5} y={-5} width={10} height={10} weight="bold" aria-hidden /><title>{label}</title>
    </g>
  );
}

function Legend({ kind }: { kind: LayoutKind }) {
  const fan = kind === 'fan';
  return (
    <div className="legend" aria-label="Graph legend">
      {fan ? <>
        <span className="legend-title">Ancestors fan</span>
        <span className="lg-item"><Swatch cls="sw-hatch" />parent not recorded</span>
        <span className="lg-item"><Swatch cls="sw-dash" />adopted, foster or step link, labelled in the slot</span>
        <span className="lg-item"><Swatch cls="sw-repeat" /><span className="tag">2 lines</span>same person in several slots</span>
        <span className="lg-item"><span className="tag">+1 family</span>another parent family is recorded, see Hourglass</span>
        <span className="lg-item legend-note">Each person gets two parent slots from one family record: the birth family when one is recorded, otherwise the first adoptive, foster or step family, drawn with a dashed outline and a label. Untick a type under Relationship types to leave it out.</span>
      </> : <>
        <span className="legend-title">Family to child</span>
        {(['birth', 'unspecified', 'adopted', 'step', 'foster', 'mixed'] as const).map((k) => (
          <span key={k} className="lg-item"><svg width="34" height="10" aria-hidden="true"><line x1="0" y1="5" x2="34" y2="5" className={`edge ${EDGE_STYLE[k].cls}`} strokeDasharray={EDGE_STYLE[k].dash} /></svg>{EDGE_STYLE[k].label}</span>
        ))}
        <span className="lg-item"><svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4" className="union" /></svg>family record</span>
        <span className="lg-item"><span className="tag">2 lines</span>one person, reached through several lines</span>
        <span className="lg-item"><CaretDown aria-hidden weight="bold" /> more relatives not shown</span>
        <span className="lg-item legend-note">Row labels name the generation relative to the selected person. A row also holds partners and any relatives you expand.</span>
      </>}
      <span className="lg-item legend-note">A “?” means the file has no evidence, not that the event never happened. Point at or focus a person to trace their line to the selected person.</span>
      <details className="kbd-help">
        <summary><CaretRight className="disclosure" aria-hidden /> Keyboard</summary>
        <ul className="kbd-list">
          <li><kbd>Tab</kbd> enter the {fan ? 'fan' : 'graph'}</li>
          <li><kbd>Up</kbd> {fan ? 'parent (outward)' : 'parent'}</li>
          <li><kbd>Down</kbd> {fan ? 'child (inward)' : 'child'}</li>
          <li><kbd>Left</kbd> <kbd>Right</kbd> {fan ? 'next person in the same ring' : 'partner or sibling in the same row'}</li>
          <li><kbd>Home</kbd> selected person</li>
          <li><kbd>Enter</kbd> open the person</li>
        </ul>
      </details>
    </div>
  );
}

const Swatch = ({ cls }: { cls: string }) => <svg className="swatch" width="22" height="14" aria-hidden="true"><rect x="1.5" y="1.5" width="19" height="11" rx="2" className={cls} /></svg>;
