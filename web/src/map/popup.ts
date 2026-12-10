// Popup content for Leaflet, built as DOM nodes with textContent only. Imported text is never parsed as HTML.
// Callers pass strings that have already been through the privacy mask.
export interface PopupEvent { id: string; label: string; date: string }
export interface PopupPlace {
  title: string;
  coords: string | null; // null = hidden (privacy mode)
  source: string; // where the coordinates came from
  basis: string | null; // stated basis, if any
  people: { who: string; events: PopupEvent[] }[];
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
};

export function popupContent(places: PopupPlace[], onEvent: (id: string) => void, note?: string): HTMLElement {
  const box = el('div', 'map-pop');
  if (note) box.appendChild(el('p', 'map-pop-note', note));
  for (const p of places) {
    const sec = el('section', 'map-pop-place');
    sec.appendChild(el('h3', 'map-pop-title', p.title));
    const dl = el('dl', 'map-pop-coords');
    dl.appendChild(el('dt', undefined, 'Coordinates'));
    const dd = el('dd');
    dd.appendChild(el('span', p.coords ? 'num' : undefined, p.coords ?? 'hidden in privacy mode'));
    dd.appendChild(document.createTextNode(` (${p.source})`));
    dl.appendChild(dd);
    if (p.basis) { dl.appendChild(el('dt', undefined, 'Basis')); dl.appendChild(el('dd', undefined, p.basis)); }
    sec.appendChild(dl);
    for (const g of p.people) {
      sec.appendChild(el('h4', 'map-pop-who', g.who));
      const ul = el('ul', 'map-pop-events');
      for (const e of g.events) {
        const li = el('li');
        const b = el('button', 'link', e.label);
        b.type = 'button';
        b.onclick = () => onEvent(e.id);
        li.appendChild(b);
        li.appendChild(el('span', 'num', e.date));
        ul.appendChild(li);
      }
      sec.appendChild(ul);
    }
    box.appendChild(sec);
  }
  return box;
}

/** Small text badge anchored to a map point (cluster counts, stop numbers). */
export function badge(className: string, text: string): HTMLElement {
  return el('span', className, text);
}
