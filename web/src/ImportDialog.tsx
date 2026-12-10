import { useEffect, useRef, useState, type DragEvent } from 'react';
import { FileArrowUp, Trash, X } from '@phosphor-icons/react';
import { api, formatBytes, type DatasetRow, type Preview } from './api.ts';
import { useMask } from './privacy.tsx';
import { GedcomHelp } from './shell/Intro.tsx';

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

interface Storage { databasePath: string; explanation: string; networkFeatures: string; limits: { maxImportBytes: number } }

export function ImportDialog({ start, datasets, onClose, onChanged }: { start: 'file' | 'demo'; datasets: DatasetRow[]; onClose: () => void; onChanged: (id?: string) => Promise<void> }) {
  const m = useMask();
  const ref = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [storage, setStorage] = useState<Storage | null>(null);
  const [deleting, setDeleting] = useState<DatasetRow | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const dragDepth = useRef(0);

  useEffect(() => { ref.current?.showModal(); api<Storage>('/api/storage').then(setStorage).catch(() => {}); if (start === 'demo') void demo(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  };
  // Seconds counter for the busy line, so a large file visibly keeps working.
  useEffect(() => {
    if (!busy) return setElapsed(0);
    const t = setInterval(() => setElapsed((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const choose = (file: File) => {
    const what = `${m.on ? 'file' : file.name}, ${formatBytes(file.size)}`;
    return run(`Reading ${what}…`, async () => {
      if (!/\.(ged|gedcom|txt|zip|gdz)$/i.test(file.name)) throw new Error(`This does not look like a GEDCOM file (${formatBytes(file.size)}). Choose a file ending in .ged, or a .zip that contains one.`);
      if (storage && file.size > storage.limits.maxImportBytes) throw new Error(`This file is ${formatBytes(file.size)}; the limit is ${formatBytes(storage.limits.maxImportBytes)}.`);
      const body = await file.arrayBuffer();
      setBusy(`Parsing ${what}…`);
      const p = await api<Preview>('/api/import/preview', { method: 'POST', body, headers: { 'x-file-name': encodeURIComponent(file.name) } });
      setPreview(p); setName(p.existing?.name ?? file.name.replace(/\.(ged|gedcom|txt|zip|gdz)$/i, ''));
    });
  };
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const drag = {
    onDragEnter: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDragging(true); },
    onDragOver: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; },
    onDragLeave: (e: DragEvent) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth.current = 0; setDragging(false);
      const file = e.dataTransfer.files[0];
      if (file && !busy && !preview) void choose(file);
    },
  };
  const demo = () => run('Preparing demo…', async () => { setPreview(await api<Preview>('/api/demo/preview', { method: 'POST' })); });
  const commit = () => run('Importing…', async () => {
    const r = await api<{ id: string }>('/api/import/commit', { method: 'POST', body: JSON.stringify({ previewId: preview!.previewId, name: preview!.kind === 'import' ? name : undefined }) });
    setPreview(null);
    await onChanged(r.id);
    ref.current?.close();
  });
  const remove = () => run('Deleting…', async () => {
    await api(`/api/datasets/${encodeURIComponent(deleting!.id)}`, { method: 'DELETE', body: JSON.stringify({ confirmName: confirmText }) });
    setDeleting(null); setConfirmText('');
    await onChanged();
  });

  const s = preview?.summary;
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="import-title" {...drag}>
      <div className="dialog-head">
        <h2 id="import-title">{preview ? 'Review before importing' : 'Import and manage data'}</h2>
        <button className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close"><X aria-hidden /></button>
      </div>
      {/* File names inside a zip are quoted in messages; privacy mode hides quoted text, as it does for warnings. */}
      {error && <div className="callout callout-error" role="alert">{m.on ? error.replace(/"[^"]*"/g, '"[hidden]"') : error}</div>}
      {busy && <div className="loading busy-line" role="status">{busy}{elapsed >= 2 && <span className="num"> {elapsed}s</span>}</div>}

      {!preview && (
        <>
          <section>
            <h3>Add a family tree</h3>
            <p className="measure">Save a GEDCOM (.ged) file from your genealogy site or program, then choose it here. You will see what was found before anything is saved.</p>
            <GedcomHelp />
            <p className="measure muted small">Recordsift reads GEDCOM 5.5.1 and the common parts of 7.0. A .zip works too, such as an Ancestry download or a GEDCOM 7 GEDZIP (.gdz). Only the GEDCOM file inside is read. Photos and other files in the zip are counted in the preview, never opened, imported or stored.</p>
            <div className={`dropzone ${dragging ? 'over' : ''}`}>
              <p className="dropzone-text">{dragging ? 'Drop the file to read it.' : 'Drop a .ged or .zip file here, or choose one.'}{storage && <span className="muted small"> Up to {formatBytes(storage.limits.maxImportBytes)}.</span>}</p>
              <div className="row">
                <label className="btn btn-primary"><FileArrowUp aria-hidden /> Choose GEDCOM file<input type="file" accept=".ged,.gedcom,.zip,.gdz,text/plain,application/zip" className="sr-only" disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void choose(f); }} /></label>
                <button className="btn" onClick={demo} disabled={!!busy}>Load demo data (synthetic)</button>
              </div>
            </div>
          </section>
          <section>
            <h3>Trees you have added</h3>
            {datasets.length === 0 ? <p className="muted">Nothing imported yet.</p> : (
              <ul className="plain dataset-list">
                {datasets.map((d) => (
                  <li key={d.id} className="dataset-row">
                    <div><strong>{m.on && d.kind === 'import' ? 'Imported tree' : d.name}</strong>{d.kind === 'demo' && <span className="tag tag-demo">Demo</span>}
                      <div className="muted small"><span className="num">{d.stats.people}</span> people, imported {new Date(d.importedAt).toLocaleString()}{m.on ? '' : `, from ${d.fileName}`}</div></div>
                    <button className="btn btn-quiet" onClick={() => { setDeleting(d); setConfirmText(''); }}><Trash aria-hidden /> Delete…</button>
                  </li>
                ))}
              </ul>
            )}
            {deleting && (
              <div className="confirm-box" role="group" aria-label="Confirm delete">
                <p>This permanently removes <strong>{m.on && deleting.kind === 'import' ? 'this imported tree' : deleting.name}</strong> and any coordinates you assigned to its places by hand or accepted from a lookup. The original GEDCOM file on your disk is not touched. Type the tree name to confirm.{m.on && deleting.kind === 'import' ? ' The name is hidden while privacy mode is on.' : ''}</p>
                <input className={m.on && deleting.kind === 'import' ? 'masked-input' : undefined} autoComplete="off" spellCheck={false} value={confirmText} onChange={(e) => setConfirmText(e.target.value)} aria-label="Type the tree name to confirm" />
                <div className="row">
                  <button className="btn btn-danger" disabled={confirmText !== deleting.name} onClick={remove}>Delete permanently</button>
                  <button className="btn" onClick={() => setDeleting(null)}>Cancel</button>
                </div>
              </div>
            )}
          </section>
          {storage && (
            <section className="muted small storage">
              <h3>Where your data lives</h3>
              <p>{storage.explanation}</p>
              <p><code>{m.on ? '[path hidden]' : storage.databasePath}</code></p>
              <p>{storage.networkFeatures}</p>
            </section>
          )}
        </>
      )}

      {preview && s && (
        <>
          {preview.kind === 'demo' && <p className="callout">Demo data: every person is invented. It is stored separately from your imports.</p>}
          {preview.existing && <div className="callout">This exact file was already imported as {m.on && preview.kind === 'import' ? 'an existing tree' : `“${preview.existing.name}”`}. Importing again replaces that tree rather than adding duplicates. Coordinates you assigned by hand or accepted from a lookup are kept.</div>}
          <dl className="stats">
            {(['people', 'families', 'events', 'sources', 'citations', 'notes', 'places'] as const).map((k) => <div key={k}><dt>{k}</dt><dd>{s.stats[k]}</dd></div>)}
          </dl>
          <dl className="facts">
            <div><dt>File</dt><dd>{m.on ? '[hidden]' : s.fileName} <span className="muted num">{formatBytes(s.bytes)}</span></dd></div>
            <div><dt>Encoding</dt><dd>{s.encoding}</dd></div>
            <div><dt>GEDCOM version</dt><dd>{s.gedcomVersion ?? 'not stated'}</dd></div>
            <div><dt>Produced by</dt><dd>{s.producedBy ?? 'unknown'}</dd></div>
            <div><dt>Places with coordinates</dt><dd className="num">{s.stats.placesWithCoordinates} of {s.stats.places}</dd></div>
          </dl>
          <details className="fold" open={s.warningCounts.error + s.warningCounts.warning > 0}>
            <summary>Problems found while reading: {count(s.warningCounts.error, 'error')}, {count(s.warningCounts.warning, 'warning')}, {count(s.warningCounts.info, 'note')}</summary>
            <ul className="warnings">
              {s.warnings.slice(0, 200).map((w, i) => <li key={i} className={`sev-${w.severity}`}><span className="sev">{w.severity}</span> {w.line ? `line ${w.line}: ` : ''}{m.on ? w.message.replace(/"[^"]*"/g, '"[hidden]"') : w.message}</li>)}
            </ul>
          </details>
          <details className="fold">
            <summary>What was read ({count(Object.keys(s.supportedFeatures).length, 'kind')} of record)</summary>
            <ul className="cols">{Object.entries(s.supportedFeatures).map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul>
          </details>
          <details className="fold">
            <summary>Kept as written, not used in the views ({count(Object.keys(s.unsupportedTags).length, 'kind')} of line)</summary>
            <p className="small muted">Nothing here is lost. These are extra lines your genealogy program wrote, such as its own ids and links to media. They are stored exactly as written and shown in each person's “original record”, but the graph, timeline, map and checkup do not use them.</p>
            <ul className="cols">{Object.entries(s.unsupportedTags).map(([k, v]) => <li key={k}><code>{k}</code>: {v}</li>)}</ul>
          </details>
          {preview.kind === 'import' && (
            <label className="field">Name for this tree<input className={m.on ? 'masked-input' : undefined} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" spellCheck={false} /></label>
          )}
          <div className="row">
            <button className="btn btn-primary" onClick={commit} disabled={!!busy || (preview.kind === 'import' && !name.trim())}>{preview.existing ? 'Replace tree' : 'Import'}</button>
            <button className="btn" onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </>
      )}
    </dialog>
  );
}
