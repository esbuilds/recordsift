// Place resolution queue: places without coordinates, manual assignment with a stated basis, and
// optional online lookup (off by default, one place at a time, see docs/GEOCODING.md).
import { useEffect, useState } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { api, type Place } from '../api.ts';
import { useMask } from '../privacy.tsx';
import { GeocodePanel, type GeocodingSettings } from './geocodePanel.tsx';
import { MODE } from '../api.ts';
import { GeocodeLookup } from './geocodeLookup.tsx';

export type PlaceEvents = { key: string; who: string; items: { id: string; label: string; date: string }[] }[];

export function ResolutionQueue({ places, ambiguous, unlocatedIds, eventsAt, onSaved }: { places: Place[]; ambiguous: Set<string>; unlocatedIds: Set<string>; eventsAt: (placeId: string) => PlaceEvents; onSaved: () => void }) {
  const m = useMask();
  const [editing, setEditing] = useState<string | null>(null);
  const [lat, setLat] = useState(''), [lon, setLon] = useState(''), [basis, setBasis] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [settings, setSettings] = useState<GeocodingSettings | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  const [geoReveal, setGeoReveal] = useState(false);
  useEffect(() => {
    let live = true;
    api<GeocodingSettings>('/api/settings').then((s) => { if (live) setSettings(s); }).catch(() => {});
    return () => { live = false; };
  }, []);
  // The query box and the results show real place text, so in privacy mode they stay hidden until revealed.
  const masked = m.on && !geoReveal;
  const canLookUp = !!settings?.geocodingEnabled && !masked;
  const refreshSettings = () => { api<GeocodingSettings>('/api/settings').then(setSettings).catch(() => {}); };
  const queue = places.filter((p) => p.lat == null).sort((a, b) => Number(unlocatedIds.has(b.id)) - Number(unlocatedIds.has(a.id)));
  const shown = showAll ? queue : queue.slice(0, 50);
  const manual = places.filter((p) => p.coordSource === 'manual');
  const geocoded = places.filter((p) => p.coordSource === 'geocoder');
  const matched = places.filter((p) => p.coordSource === 'gazetteer');
  const undo = async (id: string) => {
    setErr(null);
    try {
      await api('/api/geocode/undo', { method: 'POST', body: JSON.stringify({ placeId: id }) });
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  };
  const save = async (id: string, clear = false) => {
    setErr(null);
    try {
      await api(`/api/places/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(clear ? { clear: true } : { lat: Number(lat), lon: Number(lon), basis }) });
      setEditing(null); setLat(''); setLon(''); setBasis('');
      onSaved();
    } catch (e) { setErr((e as Error).message); }
  };
  const form = (p: Place) => (
    <form className="coord-form" onSubmit={(e) => { e.preventDefault(); void save(p.id); }}>
      <label className="field"><span className="field-label">Latitude</span><input inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} required pattern="-?\d+(\.\d+)?" /></label>
      <label className="field"><span className="field-label">Longitude</span><input inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} required pattern="-?\d+(\.\d+)?" /></label>
      <label className="field wide"><span className="field-label">Basis for this location (required)</span><input value={basis} onChange={(e) => setBasis(e.target.value)} required minLength={3} placeholder="e.g. Parish named in baptism record; Springfield, Illinois" /></label>
      <button className="btn btn-primary" type="submit">Save</button><button className="btn" type="button" onClick={() => setEditing(null)}>Cancel</button>
      {err && <div className="callout callout-error" role="alert">{err}</div>}
    </form>
  );
  const eventLines = (p: Place) => {
    const groups = eventsAt(p.id);
    if (!groups.length) return null;
    return (
      <ul className="plain queue-events">
        {groups.map((g) => (
          <li key={g.key}><span className="queue-who">{g.who}</span>
            {g.items.map((e, i) => <span key={e.id} className="queue-event">{e.label} <span className="num">{e.date}</span>{i < g.items.length - 1 ? ',' : ''}</span>)}
          </li>
        ))}
      </ul>
    );
  };
  return (
    <details className="queue" open={queue.length > 0}>
      <summary><CaretRight className="disclosure" aria-hidden /> Place resolution queue <span className="count num">{queue.length}</span></summary>
      <p className="small muted">
        {settings?.geocodingEnabled
          ? 'Online lookup is on: a place is sent only when you look it up yourself, one at a time. You can also enter coordinates by hand and say why. The original place text stays unchanged.'
          : `Places are not sent anywhere. Enter coordinates yourself and say why; the original place text stays unchanged.${MODE === 'server' ? ' Online lookup is optional and off.' : ''}`}
      </p>
      {MODE === 'server'
        ? <GeocodePanel settings={settings} onSettings={(s) => { setSettings(s); if (!s.geocodingEnabled) setLooking(null); }} masked={masked} onReveal={() => setGeoReveal(true)} />
        : <p className="small muted">Online place lookup needs the desktop app. In this browser version, enter coordinates by hand.</p>}
      <ul className="plain">
        {shown.map((p) => (
          <li key={p.id} className="queue-row">
            <div className="queue-place">
              <span className="queue-name">{m.place(p.raw)}{ambiguous.has(p.id) ? <span className="tag">several places have this name</span> : !p.raw.includes(',') && <span className="tag">may be ambiguous</span>}{unlocatedIds.has(p.id) && <span className="tag">in this view</span>}</span>
              {eventLines(p)}
            </div>
            {editing === p.id ? form(p) : looking === p.id && canLookUp
              ? <GeocodeLookup place={p} onCancel={() => setLooking(null)} onLookedUp={refreshSettings} onAccepted={() => { setLooking(null); onSaved(); }} />
              : (
                <span className="queue-actions">
                  {canLookUp && <button className="btn btn-sm" onClick={() => { setLooking(p.id); setEditing(null); setErr(null); }}>Look up</button>}
                  <button className="btn btn-sm" onClick={() => { setEditing(p.id); setLooking(null); setErr(null); }}>Assign coordinates</button>
                </span>
              )}
          </li>
        ))}
      </ul>
      {queue.length > shown.length && <button className="link" onClick={() => setShowAll(true)}>Show all {queue.length} places</button>}
      {manual.length > 0 && <>
        <h4>Assigned by hand</h4>
        <ul className="plain">{manual.map((p) => (
          <li key={p.id} className="queue-row">
            <div className="queue-place">
              <span className="queue-name">{m.place(p.raw)}</span>
              <dl className="queue-basis">
                <dt>Coordinates</dt><dd className="num">{m.on ? '[hidden]' : `${p.lat}, ${p.lon}`}</dd>
                <dt>Basis</dt><dd>{m.text(p.coordBasis)}</dd>
              </dl>
              {eventLines(p)}
            </div>
            <button className="btn btn-sm" onClick={() => save(p.id, true)}>Remove</button></li>
        ))}</ul>
      </>}
      {geocoded.length > 0 && <>
        <h4>Located by online lookup</h4>
        <ul className="plain">{geocoded.map((p) => (
          <li key={p.id} className="queue-row">
            <div className="queue-place">
              <span className="queue-name">{m.place(p.raw)}</span>
              <dl className="queue-basis">
                <dt>Coordinates</dt><dd className="num">{m.on ? '[hidden]' : `${p.lat}, ${p.lon}`}</dd>
                <dt>Basis</dt><dd>{m.text(p.coordBasis)}</dd>
              </dl>
              {eventLines(p)}
            </div>
            <button className="btn btn-sm" onClick={() => undo(p.id)}>Undo</button></li>
        ))}</ul>
      </>}
      {matched.length > 0 && <>
        <h4>Matched by name <span className="count num">{matched.length}</span></h4>
        <p className="small muted">Your file has no coordinates for these, so they were matched to a town of the same name in a place list that ships with the app. Nothing was sent anywhere and nothing is saved. Check them: a wrong match can be corrected by assigning coordinates. Place data: GeoNames (geonames.org), CC BY 4.0.</p>
        <ul className="plain">{matched.map((p) => (
          <li key={p.id} className="queue-row">
            <div className="queue-place">
              <span className="queue-name">{m.place(p.raw)}</span>
              <dl className="queue-basis">
                <dt>Coordinates</dt><dd className="num">{m.on ? '[hidden]' : `${p.lat}, ${p.lon}`}</dd>
                <dt>Basis</dt><dd>{m.text(p.coordBasis)}</dd>
              </dl>
              {eventLines(p)}
            </div>
            {editing === p.id ? form(p) : <button className="btn btn-sm" onClick={() => { setEditing(p.id); setLooking(null); setErr(null); }}>Assign coordinates</button>}
          </li>
        ))}</ul>
      </>}
      {err && editing == null && <div className="callout callout-error" role="alert">{err}</div>}
    </details>
  );
}
