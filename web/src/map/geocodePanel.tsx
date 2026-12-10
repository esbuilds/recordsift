// Opt-in panel for online place lookup: says exactly what is sent, where, and what stays on this computer.
import { useState } from 'react';
import type { GeocodingSettings } from '../../../src/core/geocode.ts';
import { api } from '../api.ts';
import './geocode.css';

export type { GeocodingSettings };

export function GeocodePanel({ settings, onSettings, masked, onReveal }: {
  settings: GeocodingSettings | null; // null: settings could not be loaded
  onSettings: (s: GeocodingSettings) => void;
  masked: boolean; // privacy mode is on and lookup controls have not been revealed
  onReveal: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const on = settings?.geocodingEnabled ?? false;
  const run = async (fn: () => Promise<GeocodingSettings>) => {
    setErr(null); setBusy(true);
    try { onSettings(await fn()); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const toggle = (next: boolean) => {
    if (!settings) return;
    const before = settings;
    onSettings({ ...settings, geocodingEnabled: next }); // show the new state at once; put it back if saving fails
    void run(() => api<GeocodingSettings>('/api/settings', { method: 'PUT', body: JSON.stringify({ geocodingEnabled: next }) }).catch((e) => { onSettings(before); throw e; }));
  };
  const clearCache = () => run(async () => {
    await api('/api/geocode/cache', { method: 'DELETE' });
    return api<GeocodingSettings>('/api/settings');
  });
  const host = settings?.geocoding.host ?? 'nominatim.openstreetmap.org';
  const cached = settings?.geocoding.cachedQueries ?? 0;
  return (
    <section className="geo-panel" aria-labelledby="geo-panel-h">
      <div className="geo-panel-head">
        <h4 id="geo-panel-h">Online place lookup (optional)</h4>
        <label className="switch">
          <input type="checkbox" role="switch" checked={on} disabled={!settings} aria-describedby="geo-panel-what" onChange={(e) => toggle(e.target.checked)} />
          <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
          {on ? 'On' : 'Off'}
        </label>
      </div>
      <div id="geo-panel-what">
        <p>Off unless you turn it on here. Turning it on sends nothing by itself, and no place is ever looked up automatically.</p>
        <dl className="geo-facts">
          <dt>What is sent</dt>
          <dd>Only the query text shown in the box, for one place at a time, when you press Send. You can edit it first to leave out private details.</dd>
          <dt>Where it goes</dt>
          <dd><code>{host}</code>, the OpenStreetMap search service. Like any website, it also sees your IP address.</dd>
          <dt>Never sent</dt>
          <dd>Names, dates, notes, sources, or any other part of your tree.</dd>
          <dt>Kept here</dt>
          <dd>
            Answers are cached in the database on this computer, so the same query is not sent twice. <span className="num">{cached}</span> cached {cached === 1 ? 'query' : 'queries'}.
            {cached > 0 && <> <button className="link" disabled={busy} onClick={() => void clearCache()}>Clear cached answers</button></>}
          </dd>
          <dt>You decide</dt>
          <dd>A result is a suggestion. Coordinates are saved only when you accept one, with the provider, query, OpenStreetMap id and date recorded as the basis. You can reject a result or undo an accepted one.</dd>
        </dl>
      </div>
      {!settings && <div className="callout small">Lookup settings could not be loaded. Entering coordinates by hand still works.</div>}
      {on && masked && (
        <div className="callout small">
          Lookup controls are hidden in privacy mode, because the query box and the results show real place text.{' '}
          <button className="link" onClick={onReveal}>Show lookup controls</button>
        </div>
      )}
      {err && <div className="callout callout-error" role="alert">{err}</div>}
    </section>
  );
}
