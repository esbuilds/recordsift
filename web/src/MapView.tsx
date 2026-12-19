// Journey map. Default background is an offline land outline bundled with the app (Natural Earth via
// world-atlas). OpenStreetMap tiles are an opt-in extra. Coordinates come from the file (MAP/LATI/LONG),
// are entered by hand with a stated basis, or come from geocoding: an opt-in, per-place lookup handled
// in map/ResolutionQueue.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { feature } from 'topojson-client';
import { CaretRight, CornersOut, Pause, Play, SkipBack, SkipForward } from '@phosphor-icons/react';
import land from 'world-atlas/land-110m.json' with { type: 'json' };
import { api, qs, reducedMotion, type Place, type TimelineData, type TimelineEvent } from './api.ts';
import { useMask } from './privacy.tsx';
import type { YearRange } from './App.tsx';
import { EVENT_GROUPS, groupOf, type EventGroup } from './timeline/groups.ts';
import { groupByDistance, spread } from './map/cluster.ts';
import { badge, popupContent, type PopupPlace } from './map/popup.ts';
import { MiniTimeline } from './map/MiniTimeline.tsx';
import { useHoverLink, type Hover } from './shell/hover.tsx';
import './map/map.css';
import { ResolutionQueue, type PlaceEvents } from './map/ResolutionQueue.tsx';
import { gazetteerBasis, matchPlace, parseGazetteer, type Gazetteer, type GazMatch } from '../../src/core/gazetteer.ts';

// Loaded once, from this site's own static files, only when some place has no coordinates.
let gazetteer: Promise<Gazetteer> | null = null;
const loadGazetteer = () => (gazetteer ??= fetch(`${import.meta.env.BASE_URL}gazetteer.tsv`).then((r) => { if (!r.ok) throw new Error(`gazetteer ${r.status}`); return r.text(); }).then(parseGazetteer).catch((e) => { gazetteer = null; throw e; }));

// Okabe-Ito: distinguishable with common colour-vision deficiencies. Colour is never the only cue (popups list names and event types).
const PALETTE = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#7f7f7f', '#000000'];
const TYPE_COLORS: Record<EventGroup, string> = { birth: '#009E73', death: '#7f7f7f', marriage: '#D55E00', migration: '#0072B2', residence: '#E69F00', other: '#CC79A7' };
const OSM_KEY = 'recordsift.osm';
const CLUSTER_PX = 34; // markers closer than this on screen are grouped
const SPLIT_ZOOM = 10; // from this zoom on, only markers at the same spot stay grouped
const SPEEDS = [2, 5, 10]; // years per second
const POPUP: L.PopupOptions = { maxWidth: 300, autoPanPaddingTopLeft: [56, 12], autoPanPaddingBottomRight: [12, 12] }; // clear of the zoom control

function useReducedMotion() {
  const [reduced, setReduced] = useState(reducedMotion());
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

export function MapView({ datasetId, personId, eventId, onEvent, years, onYears, placesVersion, onPlacesChanged }: {
  datasetId: string; personId: string; eventId: string | null; onEvent: (id: string) => void; years: YearRange; onYears: (r: YearRange) => void; placesVersion: number; onPlacesChanged: () => void;
}) {
  const m = useMask();
  const reduced = useReducedMotion();
  const [reveal, setReveal] = useState(false);
  const [data, setData] = useState<TimelineData | null>(null);
  const [stored, setPlaces] = useState<Place[]>([]);
  const [matches, setMatches] = useState<Map<string, GazMatch>>(new Map());
  const [colorBy, setColorBy] = useState<'person' | 'type'>('person');
  const [sequence, setSequence] = useState(false);
  const [seqFor, setSeqFor] = useState<string>('focus'); // 'focus' | 'all' | person id
  const [osm, setOsm] = useState(localStorage.getItem(OSM_KEY) === '1');
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(2);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(SPEEDS[1]);
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const tiles = useRef<L.TileLayer | null>(null);
  const placeMarkers = useRef(new Map<string, L.CircleMarker>()); // place id -> its own marker
  const groupOfPlace = useRef(new Map<string, () => void>()); // place id -> open the group it is drawn in
  const markerOfPlace = useRef(new Map<string, L.CircleMarker>()); // place id -> the marker or group ring it is drawn in
  const litMarkers = useRef(new Set<Element>());
  const drawn = useRef<Set<string> | null>(null); // place ids on the map after the last draw
  const openPlace = useRef<string | null>(null); // place whose popup is open
  const pendingOpen = useRef<string | null>(null); // place to open once it is drawn on its own
  const rebuilding = useRef(false);
  const yearsRef = useRef(years);
  yearsRef.current = years;

  useEffect(() => {
    api<TimelineData>(`/api/timeline?${qs({ person: personId, relatives: '1' })}`).then(setData).catch((e) => setError(e.message));
  }, [personId, placesVersion]);
  useEffect(() => { api<Place[]>(`/api/places?${qs({ dataset: datasetId })}`).then(setPlaces).catch((e) => setError(e.message)); }, [datasetId, placesVersion]);
  useEffect(() => { setPlaying(false); setSeqFor('focus'); }, [personId]);
  useEffect(() => {
    const open = stored.filter((p) => p.lat == null);
    if (!open.length) { setMatches(new Map()); return; }
    let live = true;
    loadGazetteer().then((g) => {
      if (live) setMatches(new Map(open.flatMap((p) => { const r = matchPlace(p.raw, g); return r ? [[p.id, r] as const] : []; })));
    }).catch(() => {}); // without the file the map works as before: hand entry only
    return () => { live = false; };
  }, [stored]);
  // Places without coordinates get the offline match for display only; the database is not changed.
  const places = useMemo(() => stored.map((p): Place => {
    const r = p.lat == null ? matches.get(p.id) : undefined;
    return r?.kind === 'match' ? { ...p, lat: r.lat, lon: r.lon, coordSource: 'gazetteer', coordBasis: gazetteerBasis(r) } : p;
  }), [stored, matches]);

  const showMap = !m.on || reveal;
  useEffect(() => {
    if (!showMap || !mapEl.current || map.current) return;
    const mp = L.map(mapEl.current, { worldCopyJump: true, attributionControl: true, zoomSnap: 0.5 }).setView([45, -20], 2);
    L.geoJSON(feature(land as any, (land as any).objects.land) as any, { style: { className: 'land', weight: 0.6 }, interactive: false }).addTo(mp);
    mp.attributionControl.setPrefix(false).addAttribution('Land outline: Natural Earth (public domain)');
    mp.on('zoomend', () => setZoom(mp.getZoom()));
    layer.current = L.layerGroup().addTo(mp);
    map.current = mp;
    return () => { mp.remove(); map.current = null; layer.current = null; tiles.current = null; drawn.current = null; };
  }, [showMap]);

  useEffect(() => {
    localStorage.setItem(OSM_KEY, osm ? '1' : '0');
    const mp = map.current;
    if (!mp) return;
    if (osm && !tiles.current) {
      tiles.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors', referrerPolicy: 'strict-origin-when-cross-origin' } as L.TileLayerOptions).addTo(mp);
      tiles.current.bringToBack();
    } else if (!osm && tiles.current) { tiles.current.remove(); tiles.current = null; }
  }, [osm, showMap]);

  const placeById = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  const hasCoordsAt = useCallback((placeId: string) => placeById.get(placeId)?.lat != null, [placeById]);
  const lanes = data?.lanes ?? [];
  const laneIdx = (id: string) => Math.max(0, lanes.findIndex((l) => l.personId === id));
  const nameOf = (id: string) => m.name(lanes.find((l) => l.personId === id)?.person);
  const hasCoords = (e: TimelineEvent) => placeById.get(e.place!.id)?.lat != null;
  const inRange = (e: TimelineEvent) => !years || ((e.date?.hi ?? Infinity) >= years[0] && (e.date?.lo ?? -Infinity) <= years[1]);
  const all = useMemo(() => [...(data?.events ?? []), ...(data?.undated ?? [])], [data]);
  const own = useMemo(() => (data?.events ?? []).filter((e) => e.personIds.includes(personId)), [data, personId]);

  // Linked highlight from the mini timeline and the inspector: outline the marker (or the group ring) for the
  // hovered event's place, or for every place where a hovered person has an event. Never pans or zooms.
  const allRef = useRef(all);
  allRef.current = all;
  const link = useHoverLink('map', (h: Hover | null) => {
    const want = new Set<Element>();
    const add = (placeId: string | null | undefined) => { const el = placeId ? markerOfPlace.current.get(placeId)?.getElement() : null; if (el) want.add(el); };
    if (h?.eventId) add(allRef.current.find((e) => e.id === h.eventId)?.place?.id ?? h.placeId);
    else if (h?.placeIds.length) h.placeIds.forEach(add);
    else if (h) for (const e of allRef.current) if (e.place && e.personIds.some((id) => h.personIds.includes(id))) add(e.place.id);
    litMarkers.current.forEach((el) => { if (!want.has(el)) el.classList.remove('linked-hl'); });
    want.forEach((el) => el.classList.add('linked-hl'));
    litMarkers.current = want;
  });
  const visible = all.filter((e) => e.place && (e.date?.lo != null || e.date?.hi != null ? inRange(e) : !years));
  const located = visible.filter(hasCoords);
  const unlocated = visible.filter((e) => !hasCoords(e));
  const seqPerson = seqFor === 'focus' ? personId : seqFor;

  const fit = (events: TimelineEvent[]) => {
    const pts = events.map((e) => placeById.get(e.place!.id)!).map((p) => [p.lat!, p.lon!] as L.LatLngTuple);
    if (map.current && pts.length) map.current.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 6, animate: false });
  };
  // Frame every located place for this person once, so the view holds still while the year window moves.
  const everyLocated = all.filter((e) => e.place && hasCoords(e));
  useEffect(() => { fit(everyLocated); }, [[...new Set(everyLocated.map((e) => e.place!.id))].sort().join(), showMap]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const mp = map.current, lg = layer.current;
    if (!mp || !lg) return;
    rebuilding.current = true;
    lg.clearLayers();
    rebuilding.current = false;
    placeMarkers.current.clear();
    groupOfPlace.current.clear();
    markerOfPlace.current.clear();
    litMarkers.current.clear();

    const byPlace = new Map<string, TimelineEvent[]>();
    for (const e of located) (byPlace.get(e.place!.id) ?? byPlace.set(e.place!.id, []).get(e.place!.id)!).push(e);

    // Event-location sequences: documented places in date order, one list per person. Nothing is interpolated.
    const seqLanes = !sequence ? [] : seqPerson === 'all' ? lanes : lanes.filter((l) => l.personId === seqPerson);
    const paths = seqLanes.map((l) => {
      const pts = located.filter((e) => e.personIds.includes(l.personId) && e.date?.lo != null).sort((a, b) => a.date!.lo! - b.date!.lo!).map((e) => placeById.get(e.place!.id)!);
      return { lane: l, color: PALETTE[lanes.indexOf(l) % PALETTE.length], stops: pts.filter((p, i) => i === 0 || p.id !== pts[i - 1].id) };
    }).filter((s) => s.stops.length > 1);

    const info = (p: Place, evs: TimelineEvent[]): PopupPlace => {
      const people = new Map<string, PopupPlace['people'][number]>();
      for (const e of evs) {
        const key = e.personIds.join('+');
        const g = people.get(key) ?? people.set(key, { who: e.personIds.map(nameOf).join(' and ') || 'unknown', events: [] }).get(key)!;
        g.events.push({ id: e.id, label: m.event(e), date: m.date(e.date) });
      }
      return {
        title: m.place(p.raw), coords: m.on ? null : `${p.lat!.toFixed(4)}, ${p.lon!.toFixed(4)}`,
        source: p.coordSource === 'manual' ? 'entered by hand' : p.coordSource === 'geocoder' ? 'from an online lookup you accepted' : p.coordSource === 'gazetteer' ? 'matched by name, not from your file' : 'from the imported file',
        basis: p.coordBasis ? m.text(p.coordBasis) : null, people: [...people.values()],
      };
    };
    /** Keyboard access for a marker, and the shared hover: pointing at or focusing it highlights its events elsewhere. */
    const asButton = (mk: L.CircleMarker, label: string, act: () => void, placeIds: string[]) => {
      const path = mk.getElement();
      if (!path) return;
      const personIds = [...new Set(placeIds.flatMap((pid) => byPlace.get(pid) ?? []).flatMap((e) => e.personIds))];
      const on = () => link.set({ source: 'map', placeIds, personIds }), off = () => link.set(null);
      mk.on('mouseover', on).on('mouseout', off);
      path.addEventListener('focus', on); path.addEventListener('blur', off);
      for (const pid of placeIds) markerOfPlace.current.set(pid, mk);
      path.setAttribute('tabindex', '0'); path.setAttribute('role', 'button'); path.setAttribute('aria-label', label);
      path.addEventListener('keydown', (k) => {
        const key = (k as KeyboardEvent).key;
        if (key !== 'Enter' && key !== ' ') return;
        k.preventDefault(); k.stopPropagation();
        keyMarker = path as SVGElement; // circle markers render as SVG paths
        act();
        if (mk.getPopup()) focusInPopup();
        else mp.once('zoomend', () => setTimeout(() => mp.getContainer().querySelector<HTMLElement>('.place-marker[tabindex]')?.focus(), 50));
      });
    };
    // Leaflet parses tooltip strings as HTML; imported text must only ever reach it as a text node.
    const tip = (s: string) => { const span = document.createElement('span'); span.textContent = s; return span; };
    // Keyboard: Enter on a marker opens its popup and moves focus into it; Escape closes it and returns focus.
    let keyMarker: { focus: () => void } | null = null;
    const focusInPopup = () => requestAnimationFrame(() => {
      const target = mp.getContainer().querySelector<HTMLElement>('.leaflet-popup button, .leaflet-popup a[href]');
      target?.focus();
    });
    mp.getContainer().onkeydown = (k) => {
      if (k.key !== 'Escape' || !mp.getContainer().querySelector('.leaflet-popup')) return;
      k.preventDefault(); k.stopPropagation();
      mp.closePopup();
      keyMarker?.focus();
    };
    const anchor = (at: L.LatLngExpression, node: HTMLElement) =>
      L.marker(at, { icon: L.divIcon({ className: 'map-anchor', html: node, iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(lg);

    // Lines go in first so markers stay on top and keep their clicks.
    for (const s of paths) {
      const coords = s.stops.map((p) => [p.lat!, p.lon!] as L.LatLngTuple);
      L.polyline(coords, { color: s.color, weight: 2, dashArray: '6 6', opacity: 0.85 })
        .bindTooltip(tip(`Event-location sequence for ${m.name(s.lane.person)}, not a travel route. Straight lines join documented places in date order.`)).addTo(lg);
      // A small chevron on each segment points to the later event. It is drawn on the line, not at a place.
      for (let i = 1; i < coords.length; i++) {
        const a = mp.latLngToLayerPoint(coords[i - 1]), b = mp.latLngToLayerPoint(coords[i]);
        const len = a.distanceTo(b);
        if (len < 36) continue;
        const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const at = (along: number, side: number) => mp.layerPointToLatLng([mx + ux * along - uy * side, my + uy * along + ux * side]);
        L.polyline([at(-5, 5), at(4, 0), at(-5, -5)], { color: s.color, weight: 2.5, opacity: 1, interactive: false, className: 'seq-arrow' }).addTo(lg);
      }
    }

    const z = mp.getZoom();
    const points = [...byPlace].map(([pid, evs]) => {
      const p = placeById.get(pid)!, pt = mp.latLngToLayerPoint([p.lat!, p.lon!]);
      return { id: pid, x: pt.x, y: pt.y, weight: evs.length };
    });
    const prev = drawn.current, now = new Set<string>();
    // With a sequence shown every place is drawn on its own, so each numbered stop sits on its documented place.
    for (const g of groupByDistance(points, sequence ? 0 : z >= SPLIT_ZOOM ? 4 : CLUSTER_PX)) {
      g.forEach((pt) => now.add(pt.id));
      if (g.length === 1) {
        const pid = g[0].id, p = placeById.get(pid)!, evs = byPlace.get(pid)!;
        const keys = new Set(evs.map((e) => (colorBy === 'type' ? groupOf(e.tag) : e.personIds[0])));
        const mixed = keys.size > 1;
        const fill = mixed ? '#ffffff' : colorBy === 'type' ? TYPE_COLORS[groupOf(evs[0].tag)] : PALETTE[laneIdx(evs[0].personIds[0]) % PALETTE.length];
        const cls = `place-marker${mixed ? ' mixed' : ''}${prev && !prev.has(pid) ? ' is-new' : ''}`;
        const mk = L.circleMarker([p.lat!, p.lon!], { radius: 7 + Math.min(10, evs.length * 1.5), color: '#fff', weight: 2, fillColor: fill, fillOpacity: 0.9, className: cls });
        const label = `${m.place(p.raw)}, ${evs.length} event${evs.length > 1 ? 's' : ''}`;
        mk.bindPopup(popupContent([info(p, evs)], onEvent), POPUP).bindTooltip(tip(label));
        mk.on('popupopen', () => { openPlace.current = pid; }).on('popupclose', () => { if (!rebuilding.current) openPlace.current = null; });
        mk.addTo(lg);
        asButton(mk, label, () => mk.openPopup(), [pid]);
        placeMarkers.current.set(pid, mk);
      } else {
        const members = g.map((pt) => placeById.get(pt.id)!);
        const center = mp.layerPointToLatLng([g.reduce((s, pt) => s + pt.x, 0) / g.length, g.reduce((s, pt) => s + pt.y, 0) / g.length]);
        const bounds = L.latLngBounds(members.map((p) => [p.lat!, p.lon!] as L.LatLngTuple));
        const events = g.reduce((s, pt) => s + pt.weight, 0);
        const separable = z < 12 && spread(g) * 2 ** (12 - z) >= 40;
        const mk = L.circleMarker(center, { radius: 12 + Math.min(8, g.length), weight: 2, fillOpacity: 1, className: `place-marker place-cluster${g.some((pt) => prev && !prev.has(pt.id)) ? ' is-new' : ''}` });
        const act = () => { if (separable) mp.fitBounds(bounds.pad(0.4), { maxZoom: 12, animate: !reducedMotion() }); else mk.openPopup(); };
        if (separable) mk.on('click', act);
        else mk.bindPopup(popupContent(members.map((p) => info(p, byPlace.get(p.id)!)), onEvent, 'These places share the same coordinates.'), POPUP);
        const label = `${g.length} nearby places grouped at this zoom, ${events} events. ${separable ? 'Select to zoom in and separate them.' : 'Select to list them.'}`;
        mk.bindTooltip(tip(label)).addTo(lg);
        asButton(mk, label, act, g.map((pt) => pt.id));
        anchor(center, badge('map-count', String(g.length)));
        for (const pt of g) groupOfPlace.current.set(pt.id, act);
      }
    }
    drawn.current = now;

    if (paths.length === 1) {
      // Numbered stops for one person. A place visited again carries each of its positions.
      const order = new Map<string, number[]>();
      paths[0].stops.forEach((p, i) => (order.get(p.id) ?? order.set(p.id, []).get(p.id)!).push(i + 1));
      for (const [pid, ns] of order) { const p = placeById.get(pid)!; anchor([p.lat!, p.lon!], badge('map-stop', ns.join(', '))); }
    }

    // Redrawing closes popups. Reopen the one that was open, or the one a selection asked for.
    const pend = pendingOpen.current, want = pend ?? (playing ? null : openPlace.current);
    pendingOpen.current = null;
    openPlace.current = null;
    if (want) { const mk = placeMarkers.current.get(want); if (mk) mk.openPopup(); else if (pend) groupOfPlace.current.get(pend)?.(); }
    link.refresh(); // the markers are new: put the linked highlight back on them
  }, [located.map((e) => e.id).join(), colorBy, sequence, seqPerson, places, m.on, showMap, zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  // Selecting an event elsewhere opens its place here. A grouped place is zoomed to first.
  useEffect(() => {
    const mp = map.current;
    const pid = eventId ? all.find((e) => e.id === eventId)?.place?.id : undefined;
    if (!mp || !pid) return;
    const mk = placeMarkers.current.get(pid);
    if (mk) { mp.setView(mk.getLatLng(), Math.max(mp.getZoom(), 4), { animate: false }); mk.openPopup(); }
    else if (groupOfPlace.current.has(pid)) { pendingOpen.current = pid; groupOfPlace.current.get(pid)!(); }
  }, [eventId, data, places, showMap]); // eslint-disable-line react-hooks/exhaustive-deps

  const allYears = (data?.events ?? []).flatMap((e) => [e.date!.lo, e.date!.hi]).filter((x): x is number => x != null);
  const minY = allYears.length ? Math.floor(Math.min(...allYears)) : 1800, maxY = allYears.length ? Math.ceil(Math.max(...allYears)) : 2000;
  const [y0, y1] = years ?? [minY, maxY];
  const selectedNoCoords = eventId && all.find((e) => e.id === eventId && e.place && placeById.get(e.place.id)?.lat == null);

  // Play through time: the window keeps its start and its end advances one year per tick.
  useEffect(() => {
    if (!playing) return;
    const h = setInterval(() => {
      const [a, b] = yearsRef.current ?? [minY, minY];
      const next = Math.round(b) + 1;
      if (next >= maxY) { onYears([a, maxY]); setPlaying(false); } else onYears([a, next]);
    }, 1000 / speed);
    return () => clearInterval(h);
  }, [playing, speed, minY, maxY]); // eslint-disable-line react-hooks/exhaustive-deps
  const play = () => {
    if (!years || Math.round(years[1]) >= maxY) { const from = years ? Math.round(years[0]) : minY; onYears([from, from]); }
    setPlaying(true);
  };
  const step = (dir: 1 | -1) => {
    setPlaying(false);
    if (!years) { onYears(dir > 0 ? [minY, minY] : [minY, maxY - 1]); return; }
    onYears([years[0], Math.min(maxY, Math.max(Math.round(years[0]), Math.round(years[1]) + dir))]);
  };

  const placeEvents = useMemo(() => {
    const out = new Map<string, Map<string, TimelineEvent[]>>();
    for (const e of all) {
      if (!e.place) continue;
      const byWho = out.get(e.place.id) ?? out.set(e.place.id, new Map()).get(e.place.id)!;
      const key = e.personIds.join('+');
      (byWho.get(key) ?? byWho.set(key, []).get(key)!).push(e);
    }
    return out;
  }, [all]);
  const eventsAt = (placeId: string) => [...(placeEvents.get(placeId) ?? [])].map(([key, evs]) => ({
    key, who: evs[0].personIds.map(nameOf).join(' and ') || 'unknown', items: evs.map((e) => ({ id: e.id, label: m.event(e), date: m.date(e.date) })),
  }));

  if (m.on && !reveal) {
    return (
      <div className="empty">
        <h2>Map hidden in privacy mode</h2>
        <p>Marker positions reveal real places even when labels are masked.</p>
        <button className="btn" onClick={() => setReveal(true)}>Show map with masked labels</button>
      </div>
    );
  }
  const seqName = seqPerson === 'all' ? null : nameOf(seqPerson);
  return (
    <div className="map-view">
      <div className="toolbar" role="toolbar" aria-label="Map controls">
        <label className="inline-field">Colour by <select value={colorBy} onChange={(e) => setColorBy(e.target.value as 'person' | 'type')}><option value="person">person</option><option value="type">event type</option></select></label>
        <label className="check"><input type="checkbox" checked={sequence} onChange={(e) => setSequence(e.target.checked)} /> Event-location sequence</label>
        {sequence && (
          <label className="inline-field">for <select value={seqFor} onChange={(e) => setSeqFor(e.target.value)}>
            {lanes.map((l, i) => <option key={l.personId} value={i === 0 ? 'focus' : l.personId}>{m.name(l.person)}</option>)}
            <option value="all">everyone shown (no stop numbers)</option>
          </select></label>
        )}
        <label className="check" title="Sends map tile requests (your IP and the visible area) to tile.openstreetmap.org. No family data is sent.">
          <input type="checkbox" checked={osm} onChange={(e) => setOsm(e.target.checked)} /> OpenStreetMap basemap (online)
        </label>
        <div className="spacer" />
        <button className="btn" onClick={() => fit(located)} disabled={!located.length}><CornersOut aria-hidden /> Fit markers</button>
      </div>
      {osm && <p className="callout small">The OpenStreetMap basemap downloads tiles from tile.openstreetmap.org, which sees your IP address, the area you view and this site's address. No names, places or dates are sent. Turn it off to stay fully offline.</p>}
      {sequence && (
        <p className="callout small">
          Event-location sequence, not a travel route. Dashed lines join documented event places in date order and arrows point to the later event.
          {seqName ? ` Numbers give the order for ${seqName}.` : ''} No intermediate stops are invented, and undated events are left out.
        </p>
      )}
      <div className="map-time">
        <div className="map-play" role="group" aria-label="Play through time">
          <div className="btn-group">
            <button className="btn btn-icon" onClick={() => step(-1)} aria-label="Step back one year" title="Step back one year"><SkipBack aria-hidden /></button>
            {!reduced && <button className="btn map-play-btn" onClick={() => (playing ? setPlaying(false) : play())} aria-pressed={playing}>{playing ? <Pause aria-hidden /> : <Play aria-hidden />} {playing ? 'Pause' : 'Play'}</button>}
            <button className="btn btn-icon" onClick={() => step(1)} aria-label="Step forward one year" title="Step forward one year"><SkipForward aria-hidden /></button>
          </div>
          {reduced
            ? <span className="muted small">Reduced motion is on: step one year at a time.</span>
            : <label className="inline-field">Speed <select value={speed} onChange={(e) => setSpeed(+e.target.value)}>{SPEEDS.map((s) => <option key={s} value={s}>{s} years per second</option>)}</select></label>}
        </div>
        <div className="year-slider" role="group" aria-label="Year range">
          <label>From <input type="range" min={minY} max={maxY} value={Math.round(y0)} onChange={(e) => { setPlaying(false); onYears([Math.min(+e.target.value, y1), y1]); }} /> <output>{Math.round(y0)}</output></label>
          <label>To <input type="range" min={minY} max={maxY} value={Math.round(y1)} onChange={(e) => { setPlaying(false); onYears([y0, Math.max(+e.target.value, y0)]); }} /> <output>{Math.round(y1)}</output></label>
          {years && <button className="link" onClick={() => { setPlaying(false); onYears(null); }}>All years</button>}
        </div>
      </div>
      {error && <div className="callout callout-error" role="alert">{error}</div>}
      {data && <MiniTimeline events={own} name={nameOf(personId)} eventId={eventId} onEvent={onEvent} years={years} hasCoords={hasCoordsAt} />}
      {selectedNoCoords && <p className="callout small">The selected event's place has no coordinates yet. Assign them in the resolution queue below.</p>}
      <div ref={mapEl} className="map" aria-label="Map of event places. Each marker is a place; open it for the events there." />
      <div className="legend">
        {colorBy === 'person' ? lanes.map((l, i) => <span key={l.personId} className="lg-item"><span className="dot" style={{ background: PALETTE[i % PALETTE.length] }} />{m.name(l.person)} ({l.relation})</span>)
          : EVENT_GROUPS.map((g) => <span key={g.id} className="lg-item"><span className="dot" style={{ background: TYPE_COLORS[g.id] }} />{g.label}</span>)}
        <span className="lg-item"><span className="dot map-dot-mixed" />{colorBy === 'person' ? 'several people at one place' : 'several event types at one place'}</span>
        {!sequence && <span className="lg-item"><span className="map-count map-count-key">3</span>nearby places grouped at this zoom: zoom in or select to separate</span>}
        <span className="lg-item">Marker size grows with the number of events at a place. Open a marker for the list.</span>
      </div>
      <ResolutionQueue places={places} ambiguous={new Set([...matches].filter(([, r]) => r.kind === 'ambiguous').map(([id]) => id))} unlocatedIds={new Set(unlocated.map((e) => e.place!.id))} eventsAt={eventsAt} onSaved={onPlacesChanged} />
    </div>
  );
}
