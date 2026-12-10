// Privacy mode: every component renders names, places, dates and imported text through this mask,
// so tooltips, search results, the inspector, the map and CSV export are all covered by one switch.
//
// Two masks are in play. The screen mask (PrivacyContext, `useMask`) is what the working views render with.
// The output mask (`useOutputMask`) is what anything leaving the app renders with: it is never weaker than the
// screen mask, and it hides possibly-living people unless the person using the app has turned protection off.
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import type { PersonRef } from './api.ts';
import { lifeIndex, makeMask, type LifeSubject, type Mask, type Protection } from './mask.ts';

export { makeMask, type Mask, type Protection };

export const PrivacyContext = createContext<Mask>(makeMask(false));
export const useMask = () => useContext(PrivacyContext);

// ---------- protection level (shared by every export, share image and the print stylesheet)
const KEY = 'recordsift.protection';
const LEVELS: Protection[] = ['off', 'living', 'all'];
const listeners = new Set<() => void>();
const read = (): Protection => {
  try {
    const v = localStorage.getItem(KEY) as Protection | null;
    return v && LEVELS.includes(v) ? v : 'living';
  } catch { return 'living'; }
};
let level: Protection = typeof localStorage === 'undefined' ? 'living' : read();
// The print rules in styles.css key off this attribute. Anything but "off" keeps the working views out of print.
const reflect = () => { if (typeof document !== 'undefined') document.documentElement.dataset.protection = level; };
reflect();
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => { if (e.key === KEY) { level = read(); reflect(); listeners.forEach((l) => l()); } });

export const getProtection = () => level;
export function setProtection(next: Protection) {
  if (next === level) return;
  level = next;
  try { localStorage.setItem(KEY, next); } catch { /* private browsing: the choice lasts for this page only */ }
  reflect();
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The protection level, 'living' until the person changes it. Stored under recordsift.protection. */
export function useProtection(): [Protection, (next: Protection) => void] {
  return [useSyncExternalStore(subscribe, getProtection, () => 'living' as Protection), setProtection];
}

/** The level that applies to output: Privacy mode on screen always carries through to what leaves the app. */
export function useOutputProtection(): Protection {
  const screen = useMask();
  const [chosen] = useProtection();
  return screen.on ? 'all' : chosen;
}

/**
 * Mask for exports, share images and print. `people` are the people the output covers; their life facts decide
 * who is possibly living. Anyone not listed is treated as living.
 */
export function useOutputMask(people: Iterable<LifeSubject>): Mask {
  const mode = useOutputProtection();
  return useMemo(() => makeMask(mode, lifeIndex(people)), [mode, people]);
}

/** Lifespan as two labelled facts. "Not recorded" means no evidence in the file, never "still living". */
export function Life({ p }: { p: Pick<PersonRef, 'birth' | 'death'> }) {
  const m = useMask();
  return (
    <span className="life-facts">
      <span><span className="lf-k">b.</span> <span className="num">{m.date(p.birth)}</span></span>
      <span><span className="lf-k">d.</span> {p.death ? <span className="num">{m.date(p.death)}</span> : <span className="lf-none">not recorded</span>}</span>
    </span>
  );
}
