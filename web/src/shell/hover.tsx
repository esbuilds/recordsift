// Shared hover/focus highlight across views. One view sets it (pointer hover or keyboard focus);
// the others read it to highlight the same person, event or place. It never changes the selection.
// Contract for every view:
//   - set on pointerenter/focus, clear with setHover(null) on pointerleave/blur;
//   - set only the ids you know (an event hover should also pass its personIds and placeId if known);
//   - never react to your own `source` (avoid loops and flicker);
//   - highlight only; never scroll, pan or zoom another view in response to hover.
//
// Two ways to read it:
//   - useHover(): React state. Simple, but the calling component re-renders on every hover change.
//   - useHoverLink(self, apply): no re-render. `apply` gets the hover set by another view (or null) and
//     marks DOM nodes directly, normally with paintLinked(). Use this in views with many marks.
// A hover on a grouped map marker covers several places, so `placeIds` lists them all; `placeId` stays
// the first one for readers that only need one.
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export type HoverSource = 'graph' | 'timeline' | 'map' | 'inspector' | 'research';
export interface Hover {
  source: HoverSource | null;
  personIds: string[];
  eventId: string | null;
  placeId: string | null;
  placeIds: string[];
}
export type HoverInput = Partial<Hover> & { source: HoverSource };

const EMPTY: Hover = { source: null, personIds: [], eventId: null, placeId: null, placeIds: [] };
interface Store { get: () => Hover; set: (h: HoverInput | null) => void; subscribe: (fn: (h: Hover) => void) => () => void }
interface Ctx { hover: Hover; setHover: Store['set'] }

const NO_STORE: Store = { get: () => EMPTY, set: () => {}, subscribe: () => () => {} };
const StoreContext = createContext<Store>(NO_STORE);
const HoverContext = createContext<Ctx>({ hover: EMPTY, setHover: () => {} });

const normalise = (h: HoverInput | null): Hover => {
  if (!h) return EMPTY;
  const placeIds = h.placeIds?.length ? h.placeIds : h.placeId ? [h.placeId] : [];
  return { ...EMPTY, ...h, placeIds, placeId: h.placeId ?? placeIds[0] ?? null };
};

export function HoverProvider({ children }: { children: ReactNode }) {
  const [hover, setState] = useState<Hover>(EMPTY);
  const store = useMemo<Store>(() => {
    let cur = EMPTY, queued = false;
    const subs = new Set<(h: Hover) => void>();
    return {
      get: () => cur,
      set: (h) => {
        const next = normalise(h);
        if (next === cur) return;
        cur = next;
        // Moving between two marks clears then sets in the same turn: tell the views once, with the final value.
        if (queued) return;
        queued = true;
        queueMicrotask(() => { queued = false; subs.forEach((fn) => fn(cur)); setState(cur); });
      },
      subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    };
  }, []);
  const value = useMemo<Ctx>(() => ({ hover, setHover: store.set }), [hover, store]);
  return <StoreContext.Provider value={store}><HoverContext.Provider value={value}>{children}</HoverContext.Provider></StoreContext.Provider>;
}

export const useHover = () => useContext(HoverContext);

/** True when `source` is a different view highlighting something. */
export const fromElsewhere = (h: Hover, self: HoverSource) => h.source !== null && h.source !== self;

/** Stable setter that does not subscribe the caller to hover changes. */
export const useSetHover = () => useContext(StoreContext).set;

/**
 * Calls `apply` with the hover set by another view, or null when there is none or it is this view's own.
 * Runs on every hover change and after each render of the caller (React may have replaced the marked nodes),
 * without re-rendering it. Returns the setter, and `refresh` for views that redraw outside React (the map).
 * On unmount, a hover this view set is cleared.
 */
export function useHoverLink(self: HoverSource, apply: (h: Hover | null) => void) {
  const store = useContext(StoreContext);
  const fn = useRef(apply);
  fn.current = apply;
  const run = (h: Hover) => fn.current(fromElsewhere(h, self) ? h : null);
  useLayoutEffect(() => { run(store.get()); });
  useEffect(() => {
    const off = store.subscribe(run);
    return () => { off(); if (store.get().source === self) store.set(null); };
  }, [store, self]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => ({ set: store.set, refresh: () => run(store.get()) }), [store]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Space-separated id list for a data attribute matched with [attr~="id"]. Ids never contain spaces. */
export const idList = (ids: readonly string[]) => ids.join(' ');

/**
 * Marks the elements under `root` that match the hover with the class `linked-hl`, and clears the rest.
 * An element can carry data-hl-event (one id), data-hl-place (one id) and data-hl-person (ids, space separated).
 * The most specific id wins: event, then place, then person. `mode` switches off the kinds this view has no
 * marks for (the graph has people only), so a hover on an event still reaches the person there.
 * Returns how many elements are marked.
 */
export function paintLinked(root: Element | null | undefined, h: Hover | null, mode: { event?: boolean; place?: boolean; person?: boolean } = {}): number {
  if (!root) return 0;
  const want = new Set<Element>();
  const add = (attr: string, id: string, op = '=') => root.querySelectorAll(`[${attr}${op}"${CSS.escape(id)}"]`).forEach((el) => want.add(el));
  if (h) {
    const byEvent = !!h.eventId && mode.event !== false, byPlace = h.placeIds.length > 0 && mode.place !== false;
    // An event hover matches that event only; it does not spill onto other events at the same place.
    if (byEvent) add('data-hl-event', h.eventId!);
    else if (byPlace) for (const id of h.placeIds) add('data-hl-place', id);
    // Fall back to the person only when this view has nothing more specific to match against.
    if (!byEvent && !byPlace && mode.person !== false) for (const id of h.personIds) add('data-hl-person', id, '~=');
  }
  root.querySelectorAll('.linked-hl').forEach((el) => { if (!want.has(el)) el.classList.remove('linked-hl'); });
  want.forEach((el) => el.classList.add('linked-hl'));
  return want.size;
}

/** Props for an element that announces a hover: pointer and keyboard focus set it, leaving clears it. */
export function hoverProps(set: Store['set'], h: HoverInput) {
  return {
    onPointerEnter: () => set(h),
    onPointerLeave: () => set(null),
    onFocus: () => set(h),
    onBlur: () => set(null),
  };
}
