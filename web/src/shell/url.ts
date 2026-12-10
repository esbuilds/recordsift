// View state in the query string: ?ds=<dataset id>&p=<person id>&tab=timeline&y=1880-1920&e=<event id>
// Only ids and numbers are written, never names, so a URL is safe to keep in history in privacy mode.
import type { Tab, YearRange } from '../App.tsx';

export interface UrlState { ds: string | null; person: string | null; tab: Tab; years: YearRange; event: string | null }

export const TAB_IDS: Tab[] = ['checkup', 'graph', 'timeline', 'map', 'research'];

const id = (v: string | null) => (v && v.length <= 200 ? v : null);

export function readUrl(search: string = window.location.search): UrlState {
  const q = new URLSearchParams(search);
  const person = id(q.get('p'));
  const tab = TAB_IDS.find((t) => t === q.get('tab')) ?? 'graph';
  const y = /^(-?\d{1,4})-(-?\d{1,4})$/.exec(q.get('y') ?? '');
  const years: YearRange = y && Number(y[1]) <= Number(y[2]) ? [Number(y[1]), Number(y[2])] : null;
  return { ds: id(q.get('ds')), person, tab, years: person ? years : null, event: person ? id(q.get('e')) : null };
}

export function toSearch(s: UrlState): string {
  const q = new URLSearchParams();
  if (s.ds) q.set('ds', s.ds);
  if (s.person) q.set('p', s.person);
  if (s.tab !== 'graph') q.set('tab', s.tab);
  if (s.person && s.years) q.set('y', `${Math.round(s.years[0])}-${Math.round(s.years[1])}`);
  if (s.person && s.event) q.set('e', s.event);
  const out = q.toString();
  return out ? `?${out}` : '';
}

/** Writes the state if it differs from the address bar. Dataset, person and tab changes add a history entry;
    year range and event changes replace the current one so Back is not flooded by slider drags. */
export function writeUrl(s: UrlState, forceReplace = false) {
  const next = toSearch(s);
  if (next === window.location.search) return;
  const cur = readUrl();
  const push = !forceReplace && (cur.ds !== s.ds || cur.person !== s.person || cur.tab !== s.tab);
  window.history[push ? 'pushState' : 'replaceState'](null, '', window.location.pathname + next + window.location.hash);
}
