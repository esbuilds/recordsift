// Share dialog: three artifacts made in the browser (coverage fan, checkup scorecard, "how we're related"),
// each with a preview, the protection level that applies, alt text, and PNG, SVG and print output.
// Nothing is uploaded: the data comes from the local API and the files are built on this page.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DownloadSimple, Printer, ShieldCheck, Warning, X } from '@phosphor-icons/react';
import { api, qs, type SearchResult } from '../api.ts';
import { PROTECTION_LABEL, lifeIndex, makeMask } from '../mask.ts';
import { Life, useMask, useOutputProtection } from '../privacy.tsx';
import { ProtectionControl } from './ProtectionControl.tsx';
import { fanArtifact, fanModel } from './fan.ts';
import { loadAncestry, loadRelated, type Ancestry, type Related } from './load.ts';
import { download, paint, pngBlob } from './paint.ts';
import { relatedArtifact, relatedModel } from './related.ts';
import { PALETTES, plural, toSvg, type Artifact } from './scene.ts';
import { scoreModel, scorecardArtifact } from './scorecard.ts';
import './share.css';

type Kind = 'fan' | 'score' | 'related';
const KINDS: [Kind, string][] = [['fan', 'Coverage fan'], ['score', 'Checkup scorecard'], ['related', "How we're related"]];
type Loaded<T> = { key: string; data?: T; error?: string };

function useLoaded<T>(key: string | null, load: () => Promise<T>): Loaded<T> | null {
  const [state, setState] = useState<Loaded<T> | null>(null);
  useEffect(() => {
    if (!key) { setState(null); return; }
    let live = true;
    setState({ key });
    load().then((data) => { if (live) setState({ key, data }); }, (e: Error) => { if (live) setState({ key, error: e.message }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state && state.key === key ? state : null;
}

export function ShareDialog({ focusId, onClose }: { focusId: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const screen = useMask();
  const mode = useOutputProtection();
  const [kind, setKind] = useState<Kind>('fan');
  const [depth, setDepth] = useState(4);
  const [names, setNames] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const [other, setOther] = useState<{ id: string; label: string } | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => { ref.current?.showModal(); }, []);

  const ancestry = useLoaded<Ancestry>(`${focusId}|${depth}`, () => loadAncestry(focusId, depth));
  const related = useLoaded<Related>(kind === 'related' && other ? `${focusId}|${other.id}` : null, () => loadRelated(focusId, other!.id));
  const datasetId = ancestry?.data?.datasetId;
  const found = useLoaded<SearchResult>(kind === 'related' && datasetId && query.trim().length > 1 ? `${datasetId}|${query.trim()}` : null,
    () => api<SearchResult>(`/api/search?${qs({ dataset: datasetId, q: query.trim(), limit: 8 })}`));

  const artifact = useMemo<Artifact | null>(() => {
    const p = PALETTES[theme];
    if (kind === 'related') {
      if (!related?.data) return null;
      const m = makeMask(mode, lifeIndex(related.data.facts));
      return relatedArtifact(relatedModel(related.data.rel, m), p, m);
    }
    const a = ancestry?.data;
    if (!a) return null;
    if (kind === 'score') return scorecardArtifact(scoreModel([...a.facts.values()], a.coverage, a.research, a.depth), p, mode);
    const m = makeMask(mode, lifeIndex(a.facts.values()));
    return fanArtifact(fanModel(a.slots, a.facts, m, { names }), p, m);
  }, [kind, theme, mode, names, ancestry, related]);

  // The preview is the PNG itself, drawn again once the webfonts are in.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !artifact) return;
    let live = true;
    paint(canvas, artifact.scene, 2);
    void document.fonts?.ready.then(() => { if (live) paint(canvas, artifact.scene, 2); });
    return () => { live = false; };
  }, [artifact]);

  const save = async (type: 'png' | 'svg') => {
    if (!artifact) return;
    setBusy(true); setFailed(null);
    try {
      const blob = type === 'png' ? await pngBlob(artifact.scene) : new Blob([toSvg(artifact.scene, artifact.alt)], { type: 'image/svg+xml' });
      download(`${artifact.fileBase}.${type}`, blob);
    } catch (e) { setFailed((e as Error).message); }
    setBusy(false);
  };
  const print = () => {
    // The print rules in styles.css show only the preview while this attribute is set.
    const root = document.documentElement;
    root.dataset.sharePrint = '1';
    window.addEventListener('afterprint', () => { delete root.dataset.sharePrint; }, { once: true });
    window.print();
  };

  const loading = kind === 'related' ? !!other && !related?.data && !related?.error : !ancestry?.data && !ancestry?.error;
  const error = (kind === 'related' ? related?.error : null) ?? ancestry?.error ?? failed;
  const hiddenNote = !artifact ? '' : kind === 'score' ? 'This card holds counts only: no names, dates or places.'
    : mode === 'all' ? 'Names are replaced by tags.'
    : mode === 'off' ? 'Living people can be named in this image. Ask them before you share it.'
    : artifact.hiddenPeople === 0 ? 'No possibly-living person is in this image.'
    : kind === 'fan' ? `${plural(artifact.hiddenPeople, 'possibly-living person is', 'possibly-living people are')} left blank.`
    : `${plural(artifact.hiddenPeople, 'possibly-living person is', 'possibly-living people are')} shown by role, not by name.`;
  const lock = screen.on ? 'Privacy mode is on, so everything is masked. Turn it off in the top bar to choose another level.' : undefined;

  return createPortal(
    <dialog ref={ref} className="dialog share-dialog" onClose={onClose} aria-labelledby="share-title">
      <div className="dialog-head">
        <h2 id="share-title">Share</h2>
        <button className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close"><X aria-hidden /></button>
      </div>
      <p className="small muted share-lede">Images are made in this browser from the selected person's tree. Nothing is uploaded.</p>

      <div className="share-top">
        <div className="btn-group share-kinds" role="group" aria-label="What to share">
          {KINDS.map(([k, label]) => <button key={k} className="btn" aria-pressed={kind === k} onClick={() => setKind(k)}>{label}</button>)}
        </div>
        <ProtectionControl value={screen.on ? 'all' : undefined} locked={lock ? { off: lock, living: lock } : undefined} />
      </div>

      <div className="share-options">
        {kind !== 'related' && (
          <label className="inline-field">Generations <select value={depth} onChange={(e) => setDepth(+e.target.value)}>{[2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></label>
        )}
        {kind === 'fan' && (
          <label className="check" title={mode === 'all' ? 'Not available while everyone is masked' : undefined}>
            <input type="checkbox" checked={names && mode !== 'all'} disabled={mode === 'all'} onChange={(e) => setNames(e.target.checked)} /> {mode === 'off' ? 'Show names' : 'Show names of deceased ancestors'}
          </label>
        )}
        {kind === 'related' && (
          <div className="share-pick">
            <label className="inline-field">Related to <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search for the other person…" aria-controls="share-results" autoComplete="off" /></label>
            {other && <span className="small muted">Chosen: {other.label}</span>}
            {found?.data && query.trim().length > 1 && (
              <ul id="share-results" className="share-results" aria-label="People found">
                {found.data.results.map((x) => x.person).filter((r) => r.id !== focusId).map((r) => (
                  <li key={r.id}><button className="link" onClick={() => { setOther({ id: r.id, label: screen.name(r) }); setQuery(''); }}>{screen.name(r)}</button> <span className="small muted"><Life p={r} /></span></li>
                ))}
                {found.data.results.length === 0 && <li className="small muted">No one matches.</li>}
              </ul>
            )}
          </div>
        )}
        <div className="spacer" />
        <label className="inline-field">Colours <select value={theme} onChange={(e) => setTheme(e.target.value as 'light' | 'dark')}><option value="light">Light</option><option value="dark">Dark</option></select></label>
      </div>

      {error && <div className="callout callout-error" role="alert">{error}</div>}
      {ancestry?.data?.truncated && kind !== 'related' && <div className="callout small">This tree is too wide to load in full at this depth. Some ancestors are missing from the image; choose fewer generations.</div>}

      <figure className="share-preview" data-theme-art={theme}>
        {artifact ? <canvas ref={canvasRef} role="img" aria-label={artifact.alt} />
          : <div className="share-empty">{loading ? 'Preparing the preview…' : kind === 'related' ? 'Choose the other person to see how the two are related.' : 'Nothing to show.'}</div>}
        {artifact && (
          <figcaption>
            <p className={`share-state ${mode === 'off' && kind !== 'score' ? 'is-off' : ''}`} role="status">
              {mode === 'off' && kind !== 'score' ? <Warning aria-hidden /> : <ShieldCheck aria-hidden />}
              <span><strong>Privacy: {PROTECTION_LABEL[mode]}.</strong> {hiddenNote}</span>
            </p>
            <details className="share-alt">
              <summary>Alt text</summary>
              <p className="small">{artifact.alt}</p>
            </details>
          </figcaption>
        )}
      </figure>

      <div className="row share-actions">
        <button className="btn btn-primary" disabled={!artifact || busy} onClick={() => void save('png')}><DownloadSimple aria-hidden /> Download PNG</button>
        <button className="btn" disabled={!artifact || busy} onClick={() => void save('svg')}><DownloadSimple aria-hidden /> Download SVG</button>
        <button className="btn" disabled={!artifact} onClick={print}><Printer aria-hidden /> Print</button>
        {artifact && <span className="small muted num">{artifact.fileBase}.png</span>}
      </div>
    </dialog>,
    document.body,
  );
}
