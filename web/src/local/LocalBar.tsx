// Browser build only. One bar above the app: what this copy is, that nothing is uploaded, and where the
// data is held. Keeping a copy in the browser is off until asked for, and the saved copy can be deleted here.
import { useCallback, useEffect, useState } from 'react';
import { FileArrowUp, FloppyDisk, Trash } from '@phosphor-icons/react';
import { api, formatBytes, MODE, type DatasetRow } from '../api.ts';
import { CHANGED } from './client.ts';
import { openImport } from '../shell/Intro.tsx';
import type { StorageState } from './worker.ts';
import './local.css';

const KEEP_HELP = 'Saves a copy in this browser, for this site only, so it is still here after you close the tab. Nothing leaves this device. Skip this on a shared computer.';
const NO_STORAGE = 'This browser does not allow saved storage here (for example in a private window).';

export default function LocalBar() {
  const [storage, setStorage] = useState<StorageState | null>(null);
  const [hasDemo, setHasDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api<StorageState>('/local/storage').then(setStorage).catch(() => {});
    api<DatasetRow[]>('/api/datasets').then((list) => setHasDemo(list.some((d) => d.kind === 'demo'))).catch(() => {});
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener(CHANGED, refresh);
    return () => window.removeEventListener(CHANGED, refresh);
  }, [refresh]);

  const keep = async (want: boolean) => {
    setBusy(true); setNote(null);
    try {
      // Ask the browser not to clear this site's storage on its own when disk space runs low.
      if (want) await navigator.storage?.persist?.().catch(() => false);
      setStorage(await api<StorageState>('/local/storage', { method: 'PUT', body: JSON.stringify({ keep: want }) }));
      if (!want) setNote('Saved copy deleted.');
    } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  };

  const demo = MODE === 'demo' && hasDemo;
  return (
    <aside className="local-bar" aria-label="About this copy of Recordsift">
      <p className="local-what">
        {demo && <span className="tag tag-demo">Demo data</span>}
        {demo && 'A synthetic family: every person is invented. '}
        Runs in this browser. Nothing is uploaded.
      </p>
      <span className="spacer" />
      {MODE === 'demo' && <button className="btn" onClick={openImport}><FileArrowUp aria-hidden /> Check your own GEDCOM (stays in this browser)</button>}
      <span className="local-note" role="status">{storage?.problem ?? note}</span>
      {storage && (storage.kept ? (
        <>
          {!storage.problem && <span className="local-state">Kept in this browser{storage.savedBytes !== null && <> (<span className="num">{formatBytes(storage.savedBytes)}</span>)</>}</span>}
          <button className="btn" onClick={() => keep(false)} disabled={busy}><Trash aria-hidden /> Delete saved copy</button>
        </>
      ) : (
        <>
          <span className="local-state">{storage.supported ? 'Cleared when this tab closes' : 'Held in this tab only'}</span>
          <button className="btn" onClick={() => keep(true)} disabled={busy || !storage.supported} title={storage.supported ? KEEP_HELP : NO_STORAGE} aria-describedby="local-keep-help"><FloppyDisk aria-hidden /> Keep in this browser</button>
          <span id="local-keep-help" className="sr-only">{storage.supported ? KEEP_HELP : NO_STORAGE}</span>
        </>
      ))}
    </aside>
  );
}
