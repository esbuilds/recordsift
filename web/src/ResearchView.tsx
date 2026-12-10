import { useEffect, useState } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import { api, qs, type Coverage, type Relationship, type Research, type SearchResult } from './api.ts';
import { useMask } from './privacy.tsx';
import { LINK_TEXT, PathDiagram } from './research/PathDiagram.tsx';
import { ConnectionDiagram } from './research/ConnectionDiagram.tsx';
import './research/research.css';

const RULE_TEXT: Record<string, string> = {
  chronology: 'Event order', parent_child_dates: 'Parent and child dates', missing_citation: 'Missing citations',
  conflicting_values: 'Conflicting values', reused_given_name: 'Reused given name', import_problem: 'Import problems',
};

type Finding = Research['findings'][number];

export function ResearchView({ datasetId, personId, onSelect }: { datasetId: string; personId: string; onSelect: (id: string) => void }) {
  return (
    <div className="research">
      <RelationshipExplorer datasetId={datasetId} personId={personId} onSelect={onSelect} />
      <Findings datasetId={datasetId} personId={personId} onSelect={onSelect} />
      <CoverageTable personId={personId} />
    </div>
  );
}

function RelationshipExplorer({ datasetId, personId, onSelect }: { datasetId: string; personId: string; onSelect: (id: string) => void }) {
  const m = useMask();
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<SearchResult['results']>([]);
  const [other, setOther] = useState<string | null>(null);
  const [r, setR] = useState<Relationship | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!q.trim()) return setOpts([]);
    const t = setTimeout(() => api<SearchResult>(`/api/search?${qs({ dataset: datasetId, q, limit: 8 })}`).then((x) => setOpts(x.results)).catch(() => {}), 180);
    return () => clearTimeout(t);
  }, [q, datasetId]);
  useEffect(() => {
    if (!other) return setR(null);
    setErr(null);
    let live = true;
    api<Relationship>(`/api/relationship?${qs({ a: personId, b: other })}`).then((x) => live && setR(x)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [personId, other]);

  return (
    <section className="panel-section">
      <h3>How are two people connected?</h3>
      <label className="field measure"><span className="field-label">Compare the selected person with</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="search a second person" /></label>
      {opts.length > 0 && <ul className="plain picks">{opts.map((o) => <li key={o.person.id}><button className={`result ${o.person.id === other ? 'selected' : ''}`} onClick={() => { setOther(o.person.id); setQ(''); setOpts([]); }}><span className="r-name">{m.name(o.person)}</span> <span className="r-life">{m.life(o.person)}</span></button></li>)}</ul>}
      {err && <div className="callout callout-error" role="alert">{err}</div>}
      {r && (
        <div className="rel-result">
          <p><strong>{m.name(r.a)}</strong> and <strong>{m.name(r.b)}</strong></p>
          {r.note && <p className="callout small">{r.note}</p>}
          {r.relationships.map((x, i) => {
            const nonBirth = [...new Set(x.steps.map((s) => s.pedigree ?? 'unspecified').filter((t) => t !== 'birth'))];
            return (
              <div key={i} className="rel">
                <h4>{m.name(r.b)} is {m.name(r.a)}'s {x.termOnly} <span className="tag">calculated</span></h4>
                <p className="small">{x.kind === 'shared-ancestor' ? `Common ancestor${x.commonAncestors.length > 1 ? 's' : ''}: ` : 'Through: '}{x.commonAncestors.map((c) => m.name(c)).join(' and ')}, <span className="num">{x.generationsFromA}</span> and <span className="num">{x.generationsFromB}</span> generations back</p>
                <PathDiagram rel={x} a={r.a} b={r.b} people={r.people ?? {}} onSelect={onSelect} />
                <p className="small">{x.qualifier}{nonBirth.length > 0 && ` Labelled on the diagram: ${nonBirth.map((t) => LINK_TEXT[t] ?? t).join(', ')}.`}</p>
                <details className="rs-steps">
                  <summary><CaretRight className="disclosure" aria-hidden /> Steps as text</summary>
                  <ol className="steps">{x.steps.map((s, j) => <li key={j}>{m.on ? `${s.relation} link (${LINK_TEXT[s.pedigree ?? ''] ?? s.pedigree ?? 'partner'})` : s.explanation}</li>)}</ol>
                </details>
              </div>
            );
          })}
          {r.relationships.length === 0 && r.connectingPaths.map((p, i) => {
            const partners = p.steps.filter((s) => s.relation === 'partner').length;
            const nonBirth = [...new Set(p.steps.filter((s) => s.relation !== 'partner').map((s) => s.pedigree ?? 'unspecified').filter((t) => t !== 'birth'))];
            return (
              <div key={i} className="rel">
                <h4>Connection {i + 1}: {p.kind} (<span className="num">{p.length}</span> {p.length === 1 ? 'step' : 'steps'}) <span className="tag">calculated</span></h4>
                <ConnectionDiagram path={p} a={r.a} b={r.b} people={r.people ?? {}} onSelect={onSelect} />
                <p className="small">
                  Shortest path over the recorded parent, child and partner links. A parent is drawn above its child.
                  {partners > 0 && ' A double line joins partners in a family record.'}
                  {nonBirth.length > 0 && ` Labelled on the diagram: ${nonBirth.map((t) => LINK_TEXT[t] ?? t).join(', ')}.`}
                </p>
                <details className="rs-steps">
                  <summary><CaretRight className="disclosure" aria-hidden /> Steps as text</summary>
                  <ol className="steps">{p.steps.map((s, j) => <li key={j}>{m.on ? `${s.relation} link${s.relation === 'partner' ? '' : ` (${LINK_TEXT[s.pedigree ?? 'unspecified'] ?? s.pedigree})`}` : s.explanation}</li>)}</ol>
                </details>
              </div>
            );
          })}
          <button className="link" onClick={() => onSelect(r.b.id)}>Open {m.name(r.b)}</button>
        </div>
      )}
    </section>
  );
}

function FindingDetail({ f, res, onSelect }: { f: Finding; res: Research; onSelect: (id: string) => void }) {
  const m = useMask();
  const facts = f.factIds.map((id) => res.facts?.[id]).filter((x) => !!x);
  const nameOf = (id: string) => m.nameText(id, res.people[id]?.name ?? id);
  const several = f.personIds.length > 1;
  return (
    <div className="rs-detail">
      {facts.length === 0 ? <p>{f.personIds.length ? 'This finding is about the record as a whole, not a dated fact.' : 'Reported by the importer. See the import summary for the line in the file.'}</p> : (
        <table>
          <thead><tr>{several && <th scope="col">Recorded on</th>}<th scope="col">Fact</th><th scope="col">Date</th><th scope="col">Place</th><th scope="col">Citations</th></tr></thead>
          <tbody>{facts.map((x) => (
            <tr key={x.id}>
              {several && <td>{x.ownerKind === 'person' ? nameOf(x.ownerId) : 'Family record'}</td>}
              <td>{x.tag === 'EVEN' || x.tag === 'FACT' ? m.text(x.label) : x.label}</td>
              <td className="num">{x.date ? m.date(x.date) : 'no date'}</td>
              <td>{x.place ? m.place(x.place) : <span className="muted">not recorded</span>}</td>
              <td className="num">{x.citations}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {f.personIds.length > 0 && (
        <div className="rs-actions">
          {f.personIds.map((id) => <button key={id} className="btn btn-sm" onClick={() => onSelect(id)}>Open {nameOf(id)}</button>)}
        </div>
      )}
    </div>
  );
}

function Findings({ datasetId, personId, onSelect }: { datasetId: string; personId: string; onSelect: (id: string) => void }) {
  const m = useMask();
  const [scope, setScope] = useState<'branch' | 'all'>('branch');
  const [depth, setDepth] = useState(4);
  const [rule, setRule] = useState<string | null>(null);
  const [res, setRes] = useState<Research | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setRes(null);
    setErr(null);
    let live = true;
    api<Research>(`/api/research?${qs({ dataset: datasetId, root: scope === 'branch' ? personId : undefined, depth, limit: 300 })}`)
      .then((x) => live && setRes(x)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [datasetId, personId, scope, depth]);

  const active = rule && res?.countsByRule[rule] ? rule : null;
  const shown = (res?.findings ?? []).filter((f) => !active || f.rule === active);
  const byPerson = new Map<string, Finding[]>();
  for (const f of shown) (byPerson.get(f.personIds[0] ?? '') ?? byPerson.set(f.personIds[0] ?? '', []).get(f.personIds[0] ?? '')!).push(f);
  const groupName = (id: string) => (id ? m.nameText(id, res?.people[id]?.name ?? id) : 'Import file');
  const groups = [...byPerson].map(([id, list]) => ({ id, list, review: list.filter((f) => f.severity === 'review').length }))
    .sort((x, y) => y.review - x.review || y.list.length - x.list.length || groupName(x.id).localeCompare(groupName(y.id)));
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <section className="panel-section">
      <h3>Research checks</h3>
      <div className="toolbar">
        <label className="inline-field">Scope <select value={scope} onChange={(e) => setScope(e.target.value as 'branch' | 'all')}><option value="branch">selected person and ancestors</option><option value="all">whole tree</option></select></label>
        {scope === 'branch' && <label className="inline-field">Generations <select value={depth} onChange={(e) => setDepth(+e.target.value)}>{[1, 2, 3, 4, 5, 6, 8].map((n) => <option key={n}>{n}</option>)}</select></label>}
      </div>
      {err && <div className="callout callout-error" role="alert">{err}</div>}
      {!res ? (!err && <div className="loading">Checking…</div>) : (
        <>
          <p className="small muted">{m.on ? (scope === 'branch' ? `${m.nameText(personId, personId)} and ancestors up to ${depth} generations` : 'Whole tree') : res.scope}. {res.approximateDateTolerance} Findings mark things to review; they do not say a fact is wrong, and nothing is changed automatically.{res.truncated ? ` Showing the first ${res.findings.length} of ${res.total}.` : ''}</p>
          {res.findings.length === 0 ? <p>No findings for these rules in this scope.</p> : (
            <>
              <ul className="rs-rules" aria-label="Filter findings by rule">
                <li><button className="rs-chip" aria-pressed={!active} onClick={() => setRule(null)}>All rules <span className="num">{res.total}</span></button></li>
                {res.rulesApplied.filter((r) => res.countsByRule[r.id]).map((r) => (
                  <li key={r.id}><button className="rs-chip" aria-pressed={active === r.id} onClick={() => setRule(active === r.id ? null : r.id)}>{RULE_TEXT[r.id] ?? r.id} <span className="num">{res.countsByRule[r.id]}</span></button></li>
                ))}
              </ul>
              <p className="small muted rs-rule-desc">{active ? res.rulesApplied.find((r) => r.id === active)?.description : `Grouped by person. ${plural(groups.length, 'group', 'groups')}, most findings to review first.`}</p>
              {groups.map((g, gi) => (
                <details key={g.id || 'import'} className="rs-group" open={g.review > 0 && gi < 4}>
                  <summary>
                    <CaretRight className="disclosure" aria-hidden /> {groupName(g.id)}
                    <span className="muted small rs-group-meta"><span className="num">{g.list.length}</span> {g.list.length === 1 ? 'finding' : 'findings'}{g.review > 0 && <>, <span className="num">{g.review}</span> to review</>}</span>
                  </summary>
                  <ul className="rs-findings">
                    {g.list.map((f, i) => (
                      <li key={`${f.rule}:${f.personIds.join()}:${f.factIds.join()}:${i}`}>
                        <details className="rs-finding">
                          <summary>
                            <CaretRight className="disclosure" aria-hidden />
                            <span className="tag">{RULE_TEXT[f.rule] ?? f.rule}</span>
                            <span className="rs-finding-text">
                              {m.on ? `${f.category}: ${plural(f.factIds.length, 'fact', 'facts')} involved. Wording hidden in privacy mode.` : f.explanation}
                              {m.on && f.personIds.length > 1 ? ` Also involves ${f.personIds.slice(1).map((id) => groupName(id)).join(', ')}.` : ''}
                            </span>
                          </summary>
                          <FindingDetail f={f} res={res} onSelect={onSelect} />
                        </details>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}

/** "n of d" with a bare bar whose length is the share. The slot keeps columns aligned; it has no fill. */
function Ratio({ n, d, sep = 'of' }: { n: number; d: number; sep?: string }) {
  const share = d ? Math.min(1, n / d) : 0;
  return (
    <span className="rs-ratio">
      <span className="rs-ratio-text">{n} {sep} {d}</span>
      <span className="rs-bar-slot" aria-hidden="true"><span className="rs-bar" style={{ width: `${Math.round(share * 100)}%` }} /></span>
    </span>
  );
}

function CoverageTable({ personId }: { personId: string }) {
  const [c, setC] = useState<Coverage | null>(null);
  useEffect(() => {
    let live = true;
    api<Coverage>(`/api/coverage?${qs({ root: personId, depth: 6 })}`).then((x) => live && setC(x)).catch(() => live && setC(null));
    return () => { live = false; };
  }, [personId]);
  if (!c) return null;
  return (
    <section className="panel-section">
      <h3>Ancestor coverage</h3>
      <ul className="small muted">
        {c.notes.map((n, i) => <li key={i}>{n}</li>)}
        <li>Each bar is the same count as the text beside it, drawn as a share of its own denominator: expected positions in the first column, unique people in the others.</li>
      </ul>
      {c.generations.length === 0 ? <p>No parents are recorded for this person, so there is nothing to count yet.</p> : (
        <table className="coverage">
          <thead><tr><th scope="col">Generation</th><th scope="col">Positions known / expected</th><th scope="col">Unique people</th><th scope="col">With any citation</th><th scope="col">Birth date known</th><th scope="col">Death date known</th><th scope="col">With conflicts</th></tr></thead>
          <tbody>{c.generations.map((g) => (
            <tr key={g.generation}>
              <td>{g.generation === 1 ? 'Parents' : g.generation === 2 ? 'Grandparents' : (g.generation === 3 ? 'Great-grandparents' : `${g.generation - 2}x great-grandparents`)}</td>
              <td className="num"><Ratio n={g.positionsKnown} d={g.expectedPositions} sep="/" /></td>
              <td className="num">{g.uniquePeople}{g.uniquePeople < g.positionsKnown ? <span className="tag">repeats</span> : ''}</td>
              <td className="num"><Ratio n={g.withAnyCitation} d={g.uniquePeople} /></td>
              <td className="num"><Ratio n={g.withBirthDate} d={g.uniquePeople} /></td>
              <td className="num"><Ratio n={g.withDeathDate} d={g.uniquePeople} /></td>
              <td className="num"><Ratio n={g.withConflicts} d={g.uniquePeople} /></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
