// One explicit lookup for one place: editable query, candidates with plausibility warnings, accept or reject.
// Only rendered when lookup is on and, in privacy mode, after the user has revealed the controls.
import { useId, useState } from 'react';
import { MagnifyingGlass, Warning } from '@phosphor-icons/react';
import type { CheckedCandidate, LookupResult } from '../../../src/core/geocode.ts';
import { api, type Place } from '../api.ts';

const MAX_QUERY = 200;

export function GeocodeLookup({ place, onCancel, onAccepted, onLookedUp }: { place: Place; onCancel: () => void; onAccepted: () => void; onLookedUp?: () => void }) {
  const uid = useId();
  const [query, setQuery] = useState(place.raw.slice(0, MAX_QUERY));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<LookupResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const post = <T,>(path: string, body: unknown) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
  const run = async (fn: () => Promise<void>) => {
    setErr(null); setBusy(true);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const lookup = (q: string) => run(async () => { setResult(await post<LookupResult>('/api/geocode/lookup', { placeId: place.id, query: q })); onLookedUp?.(); });
  const pick = (c: CheckedCandidate) => ({ placeId: place.id, query: result!.query, osmType: c.osmType, osmId: c.osmId });
  const accept = (c: CheckedCandidate) => run(async () => {
    await post('/api/geocode/accept', { ...pick(c), acknowledgeMismatch: c.countryCheck === 'mismatch' });
    onAccepted();
  });
  const reject = (c: CheckedCandidate) => run(async () => {
    await post('/api/geocode/reject', pick(c));
    setResult((r) => r && { ...r, candidates: r.candidates.filter((x) => x !== c), rejectedCount: r.rejectedCount + 1 });
  });
  const restore = () => run(async () => {
    await post('/api/geocode/restore-rejected', { placeId: place.id });
    setResult(await post<LookupResult>('/api/geocode/lookup', { placeId: place.id, query: result!.query }));
  });

  return (
    <div className="geo-lookup">
      <form className="coord-form" onSubmit={(e) => { e.preventDefault(); void lookup(query); }}>
        <label className="field wide">
          <span className="field-label">Query to send (edit it to leave out private details)</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} required minLength={2} maxLength={MAX_QUERY} autoComplete="off" spellCheck={false} aria-describedby={`${uid}-hint`} />
        </label>
        <button className="btn btn-primary" type="submit" disabled={busy}><MagnifyingGlass aria-hidden /> {busy && !result ? 'Sending…' : 'Send to OpenStreetMap'}</button>
        <button className="btn" type="button" onClick={onCancel}>Close</button>
      </form>
      <p id={`${uid}-hint`} className="small muted">Nothing is sent until you press Send. Only this text goes to nominatim.openstreetmap.org.</p>
      {err && <div className="callout callout-error" role="alert">{err}</div>}
      {result && (
        <div className="geo-results" aria-live="polite">
          <p className="small">
            Results for “{result.query}”. {result.cached ? 'Answered from the cache on this computer; nothing was sent.' : 'Sent just now; the answer is cached on this computer.'}
          </p>
          {result.candidates.length === 0 && <p className="small">No results to show for this query. Edit the query, or assign coordinates by hand.</p>}
          <ul className="plain">
            {result.candidates.map((c) => (
              <li key={`${c.osmType}/${c.osmId}`} className="geo-cand">
                <div className="geo-cand-body">
                  <span className="geo-cand-name">{c.displayName}</span>
                  <dl className="queue-basis">
                    <dt>Type</dt><dd>{c.type ?? 'not stated'}</dd>
                    <dt>Country</dt><dd>{c.country ?? 'not stated'}{c.countryCheck === 'unchecked' && <span className="muted"> (not checked against the place text)</span>}</dd>
                    <dt>Coordinates</dt><dd className="num">{c.lat.toFixed(4)}, {c.lon.toFixed(4)}</dd>
                    <dt>OpenStreetMap id</dt><dd className="num">{c.osmType} {c.osmId}</dd>
                  </dl>
                  {c.warning && <div className="callout callout-warn geo-warn" role="note"><Warning aria-hidden /><span><strong>Check before accepting.</strong> {c.warning}</span></div>}
                </div>
                <div className="geo-cand-actions">
                  <button className={c.countryCheck === 'mismatch' ? 'btn btn-sm' : 'btn btn-sm btn-primary'} disabled={busy} onClick={() => void accept(c)}>{c.countryCheck === 'mismatch' ? 'Accept despite mismatch' : 'Accept'}</button>
                  <button className="btn btn-sm" disabled={busy} onClick={() => void reject(c)}>Reject</button>
                </div>
              </li>
            ))}
          </ul>
          {result.rejectedCount > 0 && (
            <p className="small muted">
              <span className="num">{result.rejectedCount}</span> rejected {result.rejectedCount === 1 ? 'result is' : 'results are'} hidden for this place.{' '}
              <button className="link" disabled={busy} onClick={() => void restore()}>Show rejected results again</button>
            </p>
          )}
          <p className="small muted">{result.attribution}. Nothing is saved until you accept a result.</p>
        </div>
      )}
    </div>
  );
}
