import { useEffect, useState } from 'react';
import { CaretRight, MagnifyingGlass } from '@phosphor-icons/react';
import { api, qs, type PersonRef, type SearchResult } from './api.ts';
import { Life, useMask } from './privacy.tsx';
import { ResultsSkeleton } from './shell/Skeletons.tsx';

export function SearchPanel({ datasetId, selectedId, onSelect, recent = [] }: { datasetId: string; selectedId: string | null; onSelect: (id: string) => void; recent?: PersonRef[] }) {
  const m = useMask();
  const [q, setQ] = useState('');
  const [year, setYear] = useState('');
  const [tol, setTol] = useState('5');
  const [place, setPlace] = useState('');
  const [unknown, setUnknown] = useState(false);
  const [similar, setSimilar] = useState(false);
  const [res, setRes] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Results from another dataset are dropped at once; within a dataset the previous list stays until the next one arrives.
  useEffect(() => { setRes(null); }, [datasetId]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api<SearchResult>(`/api/search?${qs({ dataset: datasetId, q: similar && q.trim() ? `~${q}` : q, phonetic: similar ? '1' : undefined, birthYear: /^-?\d+$/.test(year) ? year : undefined, tolerance: tol, place, includeUnknown: unknown ? '1' : undefined, limit: 50 })}`)
        .then((r) => { if (live) { setRes(r); setError(null); } }).catch((e) => live && setError(e.message));
    }, 160);
    return () => { live = false; clearTimeout(t); };
  }, [datasetId, q, year, tol, place, unknown, similar]);

  const filtered = !!(year || place || unknown);
  return (
    <div className="search">
      <label className="field">
        <span className="field-label">Name</span>
        <span className="input-icon key-hint"><MagnifyingGlass aria-hidden /><input id="person-search" type="search" className={m.on ? 'masked-input' : undefined} value={q} onChange={(e) => setQ(e.target.value)} placeholder={m.on ? 'Search by name…' : 'Mary Sullivan…'} autoComplete="off" spellCheck={false} aria-keyshortcuts="/" /></span>
      </label>
      <label className="check" title="Also finds names that sound alike, such as Nowak and Novak"><input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} /> Similar spellings</label>
      <details className="filters">
        <summary><CaretRight className="disclosure" aria-hidden /> Date and place filters{filtered && <span className="tag">on</span>}</summary>
        <div className="filter-grid">
          <label className="field"><span className="field-label">Born around</span><input inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} placeholder="1880" /></label>
          <label className="field"><span className="field-label">± years</span><input inputMode="numeric" value={tol} onChange={(e) => setTol(e.target.value.replace(/\D/g, '').slice(0, 3))} /></label>
        </div>
        <label className="field"><span className="field-label">Any event place contains</span><input className={m.on ? 'masked-input' : undefined} value={place} onChange={(e) => setPlace(e.target.value)} placeholder={m.on ? 'Place…' : 'Cork…'} autoComplete="off" spellCheck={false} /></label>
        <label className="check"><input type="checkbox" checked={unknown} onChange={(e) => setUnknown(e.target.checked)} /> Include people whose birth date is unknown</label>
      </details>
      {error && <div className="callout callout-error" role="alert">{error}</div>}
      {!q && !filtered && recent.length > 0 && (
        <section className="recent" aria-label="Recently viewed">
          <h3 className="list-label">Recently viewed</h3>
          <ul className="plain">
            {recent.map((p) => (
              <li key={p.id}>
                <button className={`recent-item ${p.id === selectedId ? 'selected' : ''}`} onClick={() => onSelect(p.id)} aria-current={p.id === selectedId}>
                  <span className="r-name">{m.name(p)}</span>
                  <span className="r-life num">b. {m.short(p.birth)}{p.death ? `, d. ${m.short(p.death)}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!res && !error && <ResultsSkeleton />}
      {res && (
        <p className="result-count" aria-live="polite">
          <span className="num">{res.total}</span> {res.total === 1 ? 'match' : 'matches'}{res.truncated ? `, showing ${res.results.length}` : ''}
          {res.unknownBirthExcluded > 0 && <span className="muted">. {res.unknownBirthExcluded} with an unknown birth date are hidden.</span>}
        </p>
      )}
      <ul className="results" aria-label="Search results">
        {res?.results.map((r) => (
          <li key={r.person.id}>
            <button className={`result ${r.person.id === selectedId ? 'selected' : ''}`} onClick={() => onSelect(r.person.id)} aria-current={r.person.id === selectedId}>
              <span className="r-name">{m.name(r.person)}</span>
              <span className="r-life"><Life p={r.person} /></span>
              {r.birthPlace && <span className="r-meta">Born in {m.place(r.birthPlace)}</span>}
              {r.alternateNames.length > 0 && !m.on && <span className="r-meta">Also {r.alternateNames.join(', ')}</span>}
              {r.parents.length > 0 && <span className="r-meta">Child of {r.parents.map((p) => m.name(p!)).join(' and ')}</span>}
              {r.partners.length > 0 && <span className="r-meta">Partner of {r.partners.map((p) => m.name(p!)).join(', ')}</span>}
              {r.matchReasons.some((x) => x !== 'primary name matches') && <span className="r-why">{r.matchReasons.filter((x) => x !== 'primary name matches').join(', ')}</span>}
            </button>
          </li>
        ))}
      </ul>
      {res && res.results.length === 0 && <p className="muted small">No one matches. Try fewer words{similar ? '' : ', turn on similar spellings'}, or widen the year range.</p>}
    </div>
  );
}
