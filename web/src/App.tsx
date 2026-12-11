import { HoverProvider } from './shell/hover.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CaretRight, Desktop, EyeSlash, Keyboard, MagnifyingGlass, Moon, Sun, UploadSimple, X } from '@phosphor-icons/react';
import { api, type DatasetRow, type PersonDetail, type PersonRef } from './api.ts';
import { PrivacyContext, makeMask, useProtection } from './privacy.tsx';
import { ProtectionControl } from './share/ProtectionControl.tsx';
import { MODE } from './api.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { SearchPanel } from './SearchPanel.tsx';
import { Inspector } from './Inspector.tsx';
import { GraphView } from './GraphView.tsx';
import { TimelineView } from './TimelineView.tsx';
import { MapView } from './MapView.tsx';
import { ResearchView } from './ResearchView.tsx';
import { CheckupView } from './checkup/CheckupView.tsx';
import { readUrl, toSearch, writeUrl } from './shell/url.ts';
import { ShortcutsDialog } from './shell/ShortcutsDialog.tsx';
import { ClaudeNote, DemoIntro, GedcomHelp, OPEN_IMPORT, WHAT_IT_IS, WHERE_IT_STAYS } from './shell/Intro.tsx';

export type Tab = 'checkup' | 'graph' | 'timeline' | 'map' | 'research';
export type YearRange = [number, number] | null;
// The checkup is the first tab and the landing view. Number keys keep their earlier meaning (1 = Family graph);
// the checkup is on 0.
const TABS: [Tab, string, string][] = [['checkup', 'Tree checkup', '0'], ['graph', 'Family graph', '1'], ['timeline', 'Timeline', '2'], ['map', 'Journey map', '3'], ['research', 'Research', '4']];
const MAX_RECENT = 8;
const THEMES = [['system', 'System theme', Desktop], ['light', 'Light theme', Sun], ['dark', 'Dark theme', Moon]] as const;

const stored = (k: string) => localStorage.getItem(`recordsift.${k}`);
const store = (k: string, v: string | null) => (v === null ? localStorage.removeItem(`recordsift.${k}`) : localStorage.setItem(`recordsift.${k}`, v));

/** Below this width the three columns stack, so the person panel sits under the main view. */
const STACKED = '(max-width: 1180px)';
const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
/** On a stacked layout a choice made in the checkup would change a panel that is off screen. Bring it into view. */
const revealInspector = () => {
  if (!matchMedia(STACKED).matches) return;
  requestAnimationFrame(() => document.querySelector('.col-inspector')?.scrollIntoView({ block: 'start', behavior: smooth() }));
};

const typingIn = (t: EventTarget | null) => {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
  return t instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'range'].includes(t.type);
};

export function App() {
  const [datasets, setDatasets] = useState<DatasetRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('checkup');
  const [reviewVersion, setReviewVersion] = useState(0);
  const [years, setYears] = useState<YearRange>(null);
  // One protection level for screen and output: 'all' masks everyone on screen too; 'living' (default) hides
  // possibly-living people in exports and share images; 'off' changes nothing.
  const [protection, setProtection] = useProtection();
  const privacy = protection === 'all';
  const [theme, setTheme] = useState(stored('theme') ?? 'system');
  const [importOpen, setImportOpen] = useState<false | 'file' | 'demo'>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // On a phone the search list is folded away until asked for, so the first screen is the checkup and not a list of names.
  const [searchOpen, setSearchOpen] = useState(false);
  const [introHidden, setIntroHidden] = useState(stored('intro') === 'hidden');
  const [placesVersion, setPlacesVersion] = useState(0);
  const [recent, setRecent] = useState<{ ds: string; ref: PersonRef }[]>([]);

  // Person ids known to exist, with the dataset each belongs to. Ids arriving from the URL are checked once.
  const known = useRef(new Map<string, string>());
  const listRef = useRef<DatasetRow[]>([]);
  const dsRef = useRef(datasetId);
  dsRef.current = datasetId;
  const urlSeq = useRef(0);
  const replaceNext = useRef(true);

  /** Reads the address bar into state. Unknown or stale ids fall back to the empty state for a valid dataset. */
  const applyUrl = useCallback(async (list: DatasetRow[]) => {
    const u = readUrl();
    const n = ++urlSeq.current;
    const has = (id: string | null | undefined): id is string => !!id && list.some((d) => d.id === id);
    let person = u.person;
    if (person && !known.current.has(person)) {
      try {
        const d = await api<PersonDetail>(`/api/person/${encodeURIComponent(person)}`);
        known.current.set(person, d.provenance.datasetId);
      } catch { person = null; }
      if (n !== urlSeq.current) return;
    }
    const personDs = person ? known.current.get(person) : null;
    if (!has(personDs)) person = null;
    const ds = person ? personDs! : has(u.ds) ? u.ds : has(dsRef.current) ? dsRef.current : has(stored('dataset')) ? stored('dataset') : list[0]?.id ?? null;
    // The checkup is the landing view: an address with no person and no tab opens it. An address that names a
    // person and no tab still means the family graph, so links saved before the checkup existed keep working.
    const rawTab = new URLSearchParams(window.location.search).get('tab');
    const tab: Tab = rawTab === 'checkup' || (!rawTab && !person) ? 'checkup' : u.tab;
    const next = { ds, person, tab, years: person ? u.years : null, event: person ? u.event : null };
    window.history.replaceState(null, '', window.location.pathname + toSearch(next) + window.location.hash);
    setDatasetId(ds); setSelectedId(person); setEventId(next.event); setYears(next.years); setTab(tab);
  }, []);

  const changeDataset = useCallback((id: string | null) => {
    known.current.clear();
    setDatasetId(id); setSelectedId(null); setEventId(null); setYears(null);
    setTab('checkup'); // a newly imported or newly chosen dataset opens on its checkup
  }, []);

  /** Reloads the dataset list after an import or delete. `prefer` is the dataset just imported or replaced. */
  const refreshDatasets = useCallback(async (prefer?: string) => {
    const list = await api<DatasetRow[]>('/api/datasets');
    listRef.current = list;
    setDatasets(list);
    setReviewVersion((v) => v + 1); // a replaced dataset keeps its id, so the checkup must be asked again
    const has = (id: string | null | undefined) => !!id && list.some((d) => d.id === id);
    const cur = dsRef.current;
    if (has(prefer)) changeDataset(prefer!);
    else if (!has(cur)) changeDataset(list[0]?.id ?? null);
  }, [changeDataset]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await api<DatasetRow[]>('/api/datasets');
        if (!live) return;
        listRef.current = list;
        await applyUrl(list);
        if (live) setDatasets(list);
      } catch (e) { if (live) setLoadError((e as Error).message); }
    })();
    const onPop = () => { void applyUrl(listRef.current); };
    window.addEventListener('popstate', onPop);
    return () => { live = false; window.removeEventListener('popstate', onPop); };
  }, [applyUrl]);

  useEffect(() => {
    if (!datasets) return;
    if (MODE === 'server') store('dataset', datasetId); // browser builds do not remember file-hash ids between visits
    writeUrl({ ds: datasetId, person: selectedId, tab, years, event: eventId }, replaceNext.current);
    replaceNext.current = false;
  }, [datasets, datasetId, selectedId, tab, years, eventId]);

  useEffect(() => {
    store('theme', theme);
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme; };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  /** Opens the search (it is folded on a phone) and puts the cursor in the name field. */
  const focusSearch = useCallback(() => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      const input = document.getElementById('person-search') as HTMLInputElement | null;
      if (!input) return;
      input.scrollIntoView({ block: 'nearest' });
      input.focus({ preventScroll: true }); input.select();
    });
  }, []);

  // The bar above the app and the demo introduction ask for the import dialog with this event.
  useEffect(() => {
    const open = () => setImportOpen('file');
    window.addEventListener(OPEN_IMPORT, open);
    return () => window.removeEventListener(OPEN_IMPORT, open);
  }, []);

  // Global shortcuts. Off while typing and while a modal dialog is open (the dialog handles Esc itself).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target) || document.querySelector('dialog[open]')) return;
      if (e.key === '?') setShortcutsOpen(true);
      else if (e.key === '/') {
        if (!document.getElementById('person-search')) return;
        focusSearch();
      } else if (e.key >= '0' && e.key <= '4' && dsRef.current) setTab(TABS.find(([, , k]) => k === e.key)![0]);
      else if (e.key === 'Escape') setEventId(null);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusSearch]);

  const mask = useMemo(() => makeMask(privacy), [privacy]);
  const dataset = datasets?.find((d) => d.id === datasetId) ?? null;
  const select = useCallback((id: string, opts: { tab?: Tab; event?: string } = {}) => {
    if (dsRef.current) known.current.set(id, dsRef.current);
    setSelectedId(id); setEventId(opts.event ?? null); if (opts.tab) setTab(opts.tab);
  }, []);
  const reviewChanged = useCallback(() => setReviewVersion((v) => v + 1), []);
  const onLoaded = useCallback((ref: PersonRef) => {
    const ds = dsRef.current;
    if (ds) setRecent((cur) => (cur[0]?.ref.id === ref.id ? cur : [{ ds, ref }, ...cur.filter((r) => r.ref.id !== ref.id)].slice(0, MAX_RECENT)));
  }, []);
  // The selected person no longer exists (dataset replaced or deleted elsewhere): return to the empty state.
  const onMissing = useCallback(() => { replaceNext.current = true; setSelectedId(null); setEventId(null); setYears(null); }, []);
  const recentHere = useMemo(() => recent.filter((r) => r.ds === datasetId).map((r) => r.ref), [recent, datasetId]);

  return (
    <PrivacyContext.Provider value={mask}>
    <HoverProvider>
      <header className="topbar">
        <span className="wordmark">Recordsift</span>
        {datasets && datasets.length > 0 && (
          <label className="dataset-pick">
            <span className="sr-only">Family tree</span>
            <select value={datasetId ?? ''} onChange={(e) => changeDataset(e.target.value)}>
              {datasets.map((d) => <option key={d.id} value={d.id}>{d.kind === 'demo' ? 'Demo data (synthetic family)' : privacy ? 'Imported tree' : d.name}</option>)}
            </select>
          </label>
        )}
        {dataset?.kind === 'demo' && <span className="tag tag-demo" title="Every person in this dataset is invented">Demo</span>}
        <div className="spacer" />
        <button className="btn" onClick={() => setImportOpen('file')}><UploadSimple aria-hidden /> Import / manage data</button>
        <ProtectionControl value={protection} onChange={setProtection} />
        <button className="icon-btn shortcuts-btn" onClick={() => setShortcutsOpen(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" aria-keyshortcuts="?"><Keyboard aria-hidden /></button>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {THEMES.map(([v, label, Icon]) => (
            <button key={v} role="radio" aria-checked={theme === v} aria-label={label} title={label} onClick={() => setTheme(v)}><Icon aria-hidden /></button>
          ))}
        </div>
      </header>
      {privacy && <div className="privacy-banner" role="status"><EyeSlash aria-hidden weight="bold" /> Mask everyone is on. Names, places, exact dates, notes and source text are masked in every view and in exports.</div>}

      {loadError && <div className="callout callout-error page-msg" role="alert">{MODE === 'server' ? 'Could not reach the local server' : 'Could not start the in-browser database'}: {loadError}</div>}
      {!datasets && !loadError && <div className="loading page-msg">Loading…</div>}
      {datasets && datasets.length === 0 && (
        <main id="main" className="welcome">
          <h1>Find the weak spots in your family tree file</h1>
          <p>{WHAT_IT_IS}</p>
          <p>{WHERE_IT_STAYS}{MODE === 'server' ? '' : ' It is gone when you close the tab unless you choose to keep it.'} You will see what was found in the file before anything is saved.</p>
          <div className="row">
            <button className="btn btn-primary" onClick={() => setImportOpen('file')}><UploadSimple aria-hidden /> Import a GEDCOM file</button>
            <button className="btn" onClick={() => setImportOpen('demo')}>Try the demo family</button>
          </div>
          <p className="welcome-hint">No file to hand? The demo family is invented, so you can look around first.</p>
          <GedcomHelp />
          <ClaudeNote />
        </main>
      )}
      {dataset && (
        <div className="layout">
          <aside className="col-search" aria-label="Search people" data-folded={searchOpen ? undefined : ''}>
            <button className="search-toggle" aria-expanded={searchOpen} aria-controls="search-body" onClick={() => setSearchOpen((v) => !v)}><MagnifyingGlass aria-hidden /> Find a person <CaretRight className="disclosure" aria-hidden /></button>
            <div id="search-body" className="search-body">
              {/* Picking someone from search while on the checkup opens them in the family graph, as before the checkup existed. */}
              <SearchPanel datasetId={dataset.id} selectedId={selectedId} onSelect={(id) => { select(id, tab === 'checkup' ? { tab: 'graph' } : {}); setSearchOpen(false); }} recent={recentHere} />
            </div>
          </aside>
          <main id="main" className="col-main">
            {MODE === 'demo' && dataset.kind === 'demo' && !introHidden && <DemoIntro onHide={() => { store('intro', 'hidden'); setIntroHidden(true); }} />}
            <nav className="tabs" role="tablist" aria-label="Views"
              onKeyDown={(k) => {
                // WAI-ARIA tabs: arrows and Home/End move between tabs; only the selected tab is in the Tab order.
                const i = TABS.findIndex(([t]) => t === tab);
                const next = k.key === 'ArrowRight' ? (i + 1) % TABS.length : k.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length : k.key === 'Home' ? 0 : k.key === 'End' ? TABS.length - 1 : -1;
                if (next < 0 || !(k.target as HTMLElement).matches('[role=tab]')) return;
                k.preventDefault();
                setTab(TABS[next][0]);
                requestAnimationFrame(() => document.getElementById(`tab-${TABS[next][0]}`)?.focus());
              }}>
              {TABS.map(([t, label, key]) => (
                <button key={t} id={`tab-${t}`} role="tab" aria-selected={tab === t} aria-controls="view-panel" tabIndex={tab === t ? 0 : -1} aria-keyshortcuts={key} onClick={() => setTab(t)}>{label}</button>
              ))}
              {years && (
                <span className="range-chip">
                  Years <span className="num">{Math.round(years[0])}</span> to <span className="num">{Math.round(years[1])}</span>
                  <button className="icon-btn" onClick={() => setYears(null)} aria-label="Clear year range"><X aria-hidden /></button>
                </span>
              )}
            </nav>
            <div className="view" id="view-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
              {tab === 'checkup' ? <CheckupView datasetId={dataset.id} selectedId={selectedId} onSelect={(id) => { select(id); revealInspector(); }} onEvidence={(pid, eid) => { select(pid, { event: eid }); if (pid === selectedId && eid === eventId) revealInspector(); /* otherwise the new evidence card scrolls itself into view */ }} version={reviewVersion} onChanged={reviewChanged} />
              : !selectedId ? (
                <div className="empty">
                  <h2>Choose a person to begin</h2>
                  <p><button className="link" onClick={focusSearch}>Search for a person</button>, or press <kbd>/</kbd>. The graph, timeline and map all centre on whoever you pick. The <button className="link" onClick={() => setTab('checkup')}>tree checkup</button> covers the whole file.</p>
                  <dl className="figures">
                    <div><dt>People</dt><dd>{dataset.stats.people}</dd></div>
                    <div><dt>Families</dt><dd>{dataset.stats.families}</dd></div>
                    <div><dt>Sources</dt><dd>{dataset.stats.sources}</dd></div>
                    <div><dt>Citations</dt><dd>{dataset.stats.citations}</dd></div>
                  </dl>
                </div>
              ) : tab === 'graph' ? <GraphView focusId={selectedId} onSelect={(id) => select(id)} />
                : tab === 'timeline' ? <TimelineView datasetId={dataset.id} personId={selectedId} eventId={eventId} onEvent={setEventId} years={years} onYears={setYears} />
                : tab === 'map' ? <MapView datasetId={dataset.id} personId={selectedId} eventId={eventId} onEvent={setEventId} years={years} onYears={setYears} placesVersion={placesVersion} onPlacesChanged={() => setPlacesVersion((v) => v + 1)} />
                : <ResearchView datasetId={dataset.id} personId={selectedId} onSelect={(id) => select(id)} />}
            </div>
          </main>
          <aside className="col-inspector" aria-label="Person and evidence">
            {selectedId ? <Inspector personId={selectedId} eventId={eventId} onSelect={(id) => select(id)} onEvent={setEventId} onTab={setTab} placesVersion={placesVersion} onLoaded={onLoaded} onMissing={onMissing} reviewVersion={reviewVersion} onReviewChanged={reviewChanged} />
              : <div className="empty empty-side"><p>Names, family, events and their sources show here once you pick someone.</p></div>}
          </aside>
        </div>
      )}
      {importOpen && <ImportDialog start={importOpen} datasets={datasets ?? []} onClose={() => setImportOpen(false)} onChanged={refreshDatasets} />}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
    </HoverProvider>
    </PrivacyContext.Provider>
  );
}
