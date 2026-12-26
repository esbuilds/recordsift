// Tree checkup: the first view after an import. Counts what the file records, lists what to check next,
// and says what the file did not carry. Every name, place, date and note goes through the privacy mask.
import { useCallback, useEffect, useState } from 'react';
import { CaretRight, DownloadSimple, House } from '@phosphor-icons/react';
import { api, qs, type SearchResult } from '../api.ts';
import { useMask } from '../privacy.tsx';
import type { CheckupFinding, CheckupReport, researchLog } from '../../../src/core/checkup.ts';
import {
  CHECKUP_RULES, CHECKUP_RULE_TEXT, FACT_STATUSES, FACT_STATUS_TEXT, FINDING_STATUSES, FINDING_STATUS_TEXT, LOOK_FOR, formatResearchLog,
  type CheckupRule, type FindingStatus,
} from '../../../src/core/checkupText.ts';
import { ReviewFields, StatusFlag } from './review.tsx';
import '../research/research.css';
import './checkup.css';

type Log = ReturnType<typeof researchLog>;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "n of d" with a bare bar whose length is the share. */
function Ratio({ n, d }: { n: number; d: number }) {
  const share = d ? Math.min(1, n / d) : 0;
  return (
    <span className="rs-ratio">
      <span className="rs-ratio-text">{n} of {d}</span>
      <span className="rs-bar-slot" aria-hidden="true"><span className="rs-bar" style={{ width: `${Math.round(share * 100)}%` }} /></span>
    </span>
  );
}

function PersonPicker({ datasetId, label, onPick }: { datasetId: string; label: string; onPick: (id: string) => void }) {
  const m = useMask();
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<SearchResult['results']>([]);
  useEffect(() => {
    if (!q.trim()) return setOpts([]);
    let live = true;
    const t = setTimeout(() => api<SearchResult>(`/api/search?${qs({ dataset: datasetId, q, limit: 6 })}`).then((x) => live && setOpts(x.results)).catch(() => {}), 180);
    return () => { live = false; clearTimeout(t); };
  }, [q, datasetId]);
  return (
    <div className="ck-picker">
      <label className="field measure"><span className="field-label">{label}</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="type a name…" autoComplete="off" spellCheck={false} /></label>
      {opts.length > 0 && (
        <ul className="plain ck-picks">
          {opts.map((o) => <li key={o.person.id}><button className="ck-pick" onClick={() => { onPick(o.person.id); setQ(''); setOpts([]); }}><span className="r-name">{m.name(o.person)}</span> <span className="r-life">{m.life(o.person)}</span></button></li>)}
        </ul>
      )}
    </div>
  );
}

export function CheckupView({ datasetId, selectedId, onSelect, onEvidence, version, onChanged }: {
  datasetId: string; selectedId: string | null;
  onSelect: (id: string) => void;
  /** Opens a fact's evidence card in the inspector. */
  onEvidence: (personId: string, eventId: string) => void;
  /** Bumped whenever a review mark changes anywhere in the app. */
  version: number; onChanged: () => void;
}) {
  const m = useMask();
  const [rep, setRep] = useState<CheckupReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [fromSelected, setFromSelected] = useState(false);
  const [picking, setPicking] = useState(false);
  const [rule, setRule] = useState<CheckupRule | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const [includeLiving, setIncludeLiving] = useState(false);
  const [log, setLog] = useState<Log | null>(null);
  const [copyFrom, setCopyFrom] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => { setRep(null); setLog(null); setFromSelected(false); setPicking(false); setRule(null); setNotice(null); }, [datasetId]);
  const root = fromSelected && selectedId ? selectedId : undefined;
  useEffect(() => {
    let live = true;
    setErr(null);
    api<CheckupReport>(`/api/checkup?${qs({ dataset: datasetId, root })}`).then((x) => live && setRep(x)).catch((e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [datasetId, root, version]);
  useEffect(() => {
    let live = true;
    api<Log>(`/api/checkup/log?${qs({ dataset: datasetId, includeLiving: includeLiving ? '1' : '0' })}`).then((x) => live && setLog(x)).catch(() => live && setLog(null));
    return () => { live = false; };
  }, [datasetId, includeLiving, version]);

  const act = useCallback((p: Promise<unknown>) => { setErr(null); p.then(onChanged).catch((e) => setErr((e as Error).message)); }, [onChanged]);
  const setHome = (personId: string | null) => { setPicking(false); setFromSelected(false); act(api('/api/checkup/home', { method: 'PUT', body: JSON.stringify({ dataset: datasetId, personId }) })); };
  const saveFinding = (f: CheckupFinding, next: { status: FindingStatus; note: string }) =>
    act(api('/api/checkup/finding', { method: 'PUT', body: JSON.stringify({ dataset: datasetId, key: f.key, ...next }) }));

  const download = async (format: 'csv' | 'md') => {
    try {
      const fresh = await api<Log>(`/api/checkup/log?${qs({ dataset: datasetId, includeLiving: includeLiving ? '1' : '0' })}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([formatResearchLog(fresh.rows, fresh.meta, m, format)], { type: format === 'csv' ? 'text/csv' : 'text/markdown' }));
      a.download = `recordsift-research-todo${m.on ? '-masked' : ''}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { setErr((e as Error).message); }
  };

  if (!rep || rep.dataset.id !== datasetId) return err ? <div className="callout callout-error" role="alert">{err}</div> : <div className="loading">Checking the tree…</div>;

  const person = (id: string) => rep.people[id];
  const nameOf = (id: string) => m.nameText(id, person(id)?.name ?? id);
  const ownerOf = (factId: string) => { const f = rep.factsById[factId]; return !f ? null : f.ownerKind === 'person' ? f.ownerId : rep.familyPartners[f.ownerId]?.[0] ?? null; };
  const datasetLabel = rep.dataset.kind === 'demo' ? 'Demo data (synthetic family)' : m.on ? 'Imported tree' : rep.dataset.name;
  const f = rep.facts, fi = rep.findings, d = rep.dropped, rv = rep.review;
  const least = d.atLeast ? 'at least ' : '';

  const PersonLink = ({ id }: { id: string }) => <button className="link" onClick={() => onSelect(id)}>{nameOf(id)}</button>;
  const FactTable = ({ ids, showOwner }: { ids: string[]; showOwner: boolean }) => {
    const facts = ids.map((id) => rep.factsById[id]).filter((x) => !!x);
    if (!facts.length) return <p className="small muted">This is about the record as a whole, not a dated fact.</p>;
    return (
      <table className="ck-facts">
        <thead><tr>{showOwner && <th scope="col">Recorded on</th>}<th scope="col">Fact</th><th scope="col">Date</th><th scope="col">Place</th><th scope="col">Sources cited</th><th scope="col">Your status</th><th scope="col"><span className="sr-only">Evidence</span></th></tr></thead>
        <tbody>{facts.map((x) => {
          const owner = ownerOf(x.id);
          return (
            <tr key={x.id}>
              {showOwner && <td>{x.ownerKind === 'person' ? nameOf(x.ownerId) : 'Family record'}</td>}
              <td>{m.event(x)}</td>
              <td className="num">{x.date && x.date.kind !== 'unknown' ? m.date(x.date) : 'no date'}</td>
              <td>{x.place ? m.place(x.place) : <span className="muted">not recorded</span>}</td>
              <td className={x.citations ? 'num' : 'ck-none'}>{x.citations || 'none'}</td>
              <td><StatusFlag status={rep.factReviewsById[x.id]?.status ?? 'unreviewed'} /></td>
              <td className="ck-act">{owner && <button className="btn btn-sm" onClick={() => onEvidence(owner, x.id)}>Open evidence<span className="sr-only">: {m.event(x)} {x.date ? m.date(x.date) : ''}</span></button>}</td>
            </tr>
          );
        })}</tbody>
      </table>
    );
  };

  const shownGroups = fi.groups
    .map((g) => ({ ...g, findings: g.findings.filter((x) => (!rule || x.rule === rule) && (!hideDone || x.status === 'needs_research')) }))
    .filter((g) => g.findings.length);
  const fewFindings = fi.total <= 12;

  return (
    <div className="checkup">
      <header className="ck-head">
        <p className="ck-kicker">Tree checkup, {datasetLabel}</p>
        <h2 className="ck-headline">{rep.headline}</h2>
        <dl className="figures ck-figures">
          <div><dt>Facts recorded</dt><dd>{f.total}</dd></div>
          <div><dt>Cite a source</dt><dd>{f.cited} <span className="ck-of">of {f.total}</span></dd></div>
          <div><dt>No source cited</dt><dd>{f.uncited} <span className="ck-of">of {f.total}</span></dd></div>
          {f.onWholeRecord.people + f.onWholeRecord.families > 0 && (
            <div><dt>Records cited as a whole</dt><dd>{f.onWholeRecord.people + f.onWholeRecord.families} <span className="ck-of">of {f.people + f.families}</span></dd></div>
          )}
          <div><dt>Conflicts kept</dt><dd>{fi.byRule.conflicting_values.total}</dd></div>
          <div><dt>Date checks open</dt><dd>{fi.byRule.chronology.open + fi.byRule.parent_child_dates.open} <span className="ck-of">of {fi.byRule.chronology.total + fi.byRule.parent_child_dates.total}</span></dd></div>
        </dl>
        <details className="ck-how" open>
          <summary><CaretRight className="disclosure" aria-hidden /> How these numbers are counted</summary>
          <ul className="small">{f.definitions.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </details>
      </header>
      {err && <div className="callout callout-error" role="alert">{err}</div>}

      <section className="panel-section" aria-labelledby="ck-gen">
        <h3 id="ck-gen">Sources by generation</h3>
        <div className="ck-home">
          {rep.homePersonId ? (
            <p><House aria-hidden /> Home person: <PersonLink id={rep.homePersonId} /> <span className="muted small num">{m.life(person(rep.homePersonId) ?? { birth: null, death: null })}</span></p>
          ) : <p>Choose a home person, usually yourself or the person the tree was built around. The counts below start from them and go up through their recorded ancestors.</p>}
          <div className="row">
            <button className="btn btn-sm" onClick={() => setPicking((v) => !v)} aria-expanded={picking}>{rep.homePersonId ? 'Change home person' : 'Choose home person'}</button>
            {selectedId && selectedId !== rep.homePersonId && <button className="btn btn-sm" onClick={() => setHome(selectedId)}>Use the selected person</button>}
            {rep.homePersonId && selectedId && selectedId !== rep.homePersonId && (
              <label className="ck-check"><input type="checkbox" checked={fromSelected} onChange={(e) => setFromSelected(e.target.checked)} /> Count from the selected person for now</label>
            )}
          </div>
          {picking && <PersonPicker datasetId={datasetId} label="Find the home person" onPick={setHome} />}
        </div>
        {rep.generations.length > 0 && (
          <>
            <table className="ck-gens">
              <caption className="sr-only">Facts with and without a cited source, per generation</caption>
              <thead><tr><th scope="col">Generation</th><th scope="col">People</th><th scope="col">Facts</th><th scope="col">Cite a source</th><th scope="col">No source cited</th></tr></thead>
              <tbody>{rep.generations.map((g) => (
                <tr key={g.generation}>
                  <th scope="row">{g.generation === 0 ? (rep.rootId && rep.rootId !== rep.homePersonId ? nameOf(rep.rootId) : 'Home person') : g.label}</th>
                  <td className="num">{g.people}</td>
                  <td className="num">{g.facts}</td>
                  <td className="num">{g.facts ? <Ratio n={g.cited} d={g.facts} /> : <span className="muted">no facts recorded</span>}</td>
                  <td className="num">{g.facts ? `${g.uncited} of ${g.facts}` : ''}</td>
                </tr>
              ))}</tbody>
            </table>
            <p className="small muted ck-note">{rep.generationNote} The bar is the same share as the text beside it. A generation that is missing here has no recorded people; that is missing information, not proof there were none.</p>
          </>
        )}
      </section>

      <section className="panel-section" aria-labelledby="ck-find">
        <h3 id="ck-find">Things to check</h3>
        {fi.total === 0 ? <p>No conflicting facts, date problems or reused given names were found by these checks. That is not proof the tree is right, only that these checks found nothing.</p> : (
          <>
            <ul className="rs-rules" aria-label="Filter by kind of finding">
              <li><button className="rs-chip" aria-pressed={!rule} onClick={() => setRule(null)}>All <span className="num">{fi.open} open of {fi.total}</span></button></li>
              {CHECKUP_RULES.filter((r) => fi.byRule[r].total).map((r) => (
                <li key={r}><button className="rs-chip" aria-pressed={rule === r} onClick={() => setRule(rule === r ? null : r)}>{CHECKUP_RULE_TEXT[r]} <span className="num">{fi.byRule[r].open} of {fi.byRule[r].total}</span></button></li>
              ))}
            </ul>
            <label className="ck-check"><input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} /> Hide findings I have marked as reviewed or intentional</label>
            <p className="small muted ck-note">Grouped by person. {fi.tolerance}{fi.groupsTotal > fi.groups.length ? ` Showing the first ${fi.groups.length} of ${fi.groupsTotal} people.` : ''}</p>
            {shownGroups.length === 0 && <p>Nothing left to show with this filter.</p>}
            {shownGroups.map((g, gi) => (
              <details key={g.personId || 'none'} className="ck-group" open={gi < 6 && (g.open > 0 || fewFindings)}>
                <summary>
                  <CaretRight className="disclosure" aria-hidden /> {g.personId ? nameOf(g.personId) : 'Family record'}
                  <span className="muted small ck-meta"><span className="num">{g.findings.length}</span> {g.findings.length === 1 ? 'finding' : 'findings'}{g.personId && person(g.personId) ? <>, <span className="num">{m.life(person(g.personId)!)}</span></> : null}</span>
                </summary>
                <ul className="ck-findings">
                  {g.findings.map((x) => (
                    <li key={x.key} className="ck-finding">
                      <p className="ck-finding-head">
                        <span className="tag">{CHECKUP_RULE_TEXT[x.rule]}</span>
                        {x.severity === 'info' && <span className="tag">doubtful, not impossible</span>}
                        {x.status !== 'needs_research' && <span className="tag ck-done">{FINDING_STATUS_TEXT[x.status]}</span>}
                      </p>
                      <p className="ck-finding-text">
                        {m.on ? `${plural(x.factIds.length, 'fact', 'facts')} involved. The wording is hidden while names are masked.` : x.explanation}
                        {x.personIds.length > 1 && <> Also involves {x.personIds.slice(1).map((id, i) => <span key={id}>{i ? ', ' : ''}<PersonLink id={id} /></span>)}.</>}
                      </p>
                      {x.rule === 'conflicting_values' && x.factIds.length > 0 && <p className="small muted">Every recorded value is kept, side by side. Nothing is merged or picked for you.</p>}
                      <FactTable ids={x.factIds} showOwner={x.personIds.length > 1} />
                      <p className="small ck-look"><strong>What to look for:</strong> {x.rule === 'chronology' && x.severity === 'info' ? LOOK_FOR.lifespan : LOOK_FOR[x.rule]}</p>
                      <div className="ck-finding-actions">
                        <ReviewFields label="Your status for this finding" status={x.status} note={x.note} statuses={FINDING_STATUSES} text={FINDING_STATUS_TEXT} onSave={(next) => saveFinding(x, next)} />
                        {g.personId && <button className="btn btn-sm" onClick={() => onSelect(g.personId)}>Open {nameOf(g.personId)}</button>}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </>
        )}
      </section>

      <section className="panel-section" aria-labelledby="ck-todo">
        <h3 id="ck-todo">Research to-do</h3>
        <p className="measure">Open findings and the facts you marked "Working theory", as a list to take to an archive or keep with your notes. Each row has the person's record id, the fact, what to look for and your note.</p>
        <label className="ck-check"><input type="checkbox" checked={includeLiving} onChange={(e) => setIncludeLiving(e.target.checked)} /> Include people who may still be living</label>
        {log && (
          <p className="small muted ck-note">
            <span className="num">{log.rows.length}</span> {log.rows.length === 1 ? 'item' : 'items'} will be listed ({plural(log.meta.open, 'open finding', 'open findings')}, {plural(log.meta.workingTheories, 'working theory', 'working theories')}).{' '}
            {includeLiving
              ? 'People who may still be living are included. Think before you share the file.'
              : `${plural(log.meta.excludedLiving, 'item is', 'items are')} left out because a person named in ${log.meta.excludedLiving === 1 ? 'it' : 'them'} may still be living: no death or burial is recorded, and their dates do not show a birth more than 110 years ago.`}
            {m.on ? ' Names, places, exact dates and notes will be masked in the file.' : ''}
          </p>
        )}
        <div className="row">
          <button className="btn" onClick={() => void download('csv')}><DownloadSimple aria-hidden /> Save as CSV</button>
          <button className="btn" onClick={() => void download('md')}><DownloadSimple aria-hidden /> Save as Markdown</button>
        </div>
      </section>

      <section className="panel-section" aria-labelledby="ck-marks">
        <h3 id="ck-marks">Your review marks</h3>
        <p className="measure">Set a status on any fact from its evidence card. Marks and notes are yours: they are stored on this computer, apart from the imported file, and are kept when you import the file again.</p>
        <dl className="ck-status-counts">
          {FACT_STATUSES.map((s) => <div key={s}><dt><StatusFlag status={s} /></dt><dd className="num">{rv.statusCounts[s]} <span className="ck-of">of {f.total}</span></dd></div>)}
        </dl>
        {rv.marked.length > 0 && (
          <table className="ck-marked">
            <thead><tr><th scope="col">Status</th><th scope="col">Person</th><th scope="col">Fact</th><th scope="col">Your note</th><th scope="col"><span className="sr-only">Evidence</span></th></tr></thead>
            <tbody>{rv.marked.map((x) => {
              const fact = rep.factsById[x.eventId];
              if (!fact) return null;
              return (
                <tr key={x.eventId}>
                  <td><StatusFlag status={x.status} /></td>
                  <td>{x.personId ? <PersonLink id={x.personId} /> : 'Family record'}</td>
                  <td>{m.event(fact)} <span className="num">{fact.date && fact.date.kind !== 'unknown' ? m.date(fact.date) : ''}</span>{fact.place ? `, ${m.place(fact.place)}` : ''}</td>
                  <td>{x.note ? m.text(x.note) : <span className="muted">none</span>}</td>
                  <td className="ck-act">{x.personId && <button className="btn btn-sm" onClick={() => onEvidence(x.personId!, x.eventId)}>Open evidence</button>}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
        {rv.markedTotal > rv.marked.length && <p className="small muted">Showing the first {rv.marked.length} of {rv.markedTotal} marked facts.</p>}
        {rv.orphanedTotal > 0 && (
          <div className="callout callout-warn ck-orphans">
            <p><strong>{plural(rv.orphanedTotal, 'mark no longer matches', 'marks no longer match')} anything in this file.</strong> The fact or finding was changed or removed in the file you imported last. The marks are kept until you remove them.</p>
            <ul className="small">
              {[...rv.orphanedFacts, ...rv.orphanedFindings].map((o) => (
                <li key={o.key}>
                  {o.status in FACT_STATUS_TEXT ? FACT_STATUS_TEXT[o.status as keyof typeof FACT_STATUS_TEXT] : FINDING_STATUS_TEXT[o.status as FindingStatus] ?? o.status}:{' '}
                  {o.personId ? <PersonLink id={o.personId} /> : <>record <code>{o.record || 'unknown'}</code></>}, {m.text(o.label)}{o.note ? <> (note: {m.text(o.note)})</> : null}
                </li>
              ))}
            </ul>
            <button className="btn btn-sm" onClick={() => act(api('/api/checkup/orphans/clear', { method: 'POST', body: JSON.stringify({ dataset: datasetId }) }))}>Remove these marks</button>
          </div>
        )}
        {rv.copyFrom.length > 0 && (
          <div className="ck-copy">
            <p className="small measure">Imported a newer export of a tree you already marked? Copy the marks across. They attach to facts that match by record id, fact, date and place; the rest are listed above as no longer matching.</p>
            <div className="row">
              <label className="inline-field">Copy marks from{' '}
                <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                  <option value="">choose a tree…</option>
                  {rv.copyFrom.map((c, i) => <option key={c.id} value={c.id}>{c.kind === 'demo' ? 'Demo data (synthetic family)' : m.on ? `Imported tree ${i + 1}` : c.name} ({plural(c.marks, 'mark', 'marks')})</option>)}
                </select>
              </label>
              <button className="btn btn-sm" disabled={!copyFrom} onClick={() => {
                setNotice(null);
                api<{ copied: number; orphaned: number }>('/api/checkup/carry', { method: 'POST', body: JSON.stringify({ from: copyFrom, to: datasetId }) })
                  .then((r) => { setNotice(`${plural(r.copied, 'mark', 'marks')} copied.`); onChanged(); }).catch((e) => setErr((e as Error).message));
              }}>Copy marks</button>
              {notice && <span className="small" role="status">{notice}</span>}
            </div>
          </div>
        )}
      </section>

      <section className="panel-section" aria-labelledby="ck-drop">
        <h3 id="ck-drop">What this file did not carry, or we could not read</h3>
        <p className="small muted measure">{d.basis}</p>
        <table className="ck-dropped">
          <tbody>
            <tr>
              <th scope="row">Media</th>
              <td className="num">{d.mediaRecords + d.mediaLinks}</td>
              <td>{d.mediaRecords + d.mediaLinks === 0
                ? 'No media records or links are present in this file.'
                : `${plural(d.mediaRecords, 'media record', 'media records')} and ${plural(d.mediaLinks, 'link to media', 'links to media')}. The pictures and documents themselves are not present in this file: a GEDCOM file holds file names only, and Recordsift does not read them.`}</td>
            </tr>
            <tr>
              <th scope="row">Dates kept as written</th>
              <td className="num">{least}{d.unparsedDates}</td>
              <td>{d.unparsedDates ? 'Date text we could not interpret. It is shown exactly as written and is left out of date checks.' : 'Every date in the file was interpreted.'}</td>
            </tr>
            <tr>
              <th scope="row">Pointers to missing records</th>
              <td className="num">{least}{d.unresolvedPointers}</td>
              <td>{d.unresolvedPointers ? 'Links to a person, family, source or note record that is not present in this file.' : 'Every pointer leads to a record in the file.'}</td>
            </tr>
            <tr>
              <th scope="row">Lines skipped</th>
              <td className="num">{least}{d.skippedLines}</td>
              <td>{d.skippedLines ? 'Lines that do not follow the GEDCOM format. See the import summary for line numbers.' : 'No line was skipped.'}</td>
            </tr>
            <tr>
              <th scope="row">Tags kept but not interpreted</th>
              <td className="num">{d.uninterpretedTotal}</td>
              <td>
                {d.uninterpretedTotal === 0 ? 'Every tag in the file was interpreted.' : (
                  <details className="ck-tags">
                    <summary><CaretRight className="disclosure" aria-hidden /> {plural(d.uninterpretedTags.length, 'kind of tag', 'kinds of tag')}, stored with the record and shown in the inspector</summary>
                    <ul className="plain small">{d.uninterpretedTags.map((t) => <li key={t.path}><code>{t.path}</code> <span className="num">{t.count}</span></li>)}</ul>
                  </details>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
  );
}
