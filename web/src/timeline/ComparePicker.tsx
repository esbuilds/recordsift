// "Compare with…": search people in the current dataset and add them as extra timeline lanes.
import { useEffect, useId, useRef, useState } from 'react';
import { MagnifyingGlass, UsersThree } from '@phosphor-icons/react';
import { api, qs, type PersonRef, type SearchResult } from '../api.ts';
import { Life, useMask } from '../privacy.tsx';

export function ComparePicker({ datasetId, exclude, remaining, onAdd }: {
  datasetId: string; exclude: Set<string>; remaining: number; onAdd: (p: PersonRef) => void;
}) {
  const m = useMask();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [alignRight, setAlignRight] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !datasetId) return;
    let live = true;
    const t = setTimeout(() => {
      api<SearchResult>(`/api/search?${qs({ dataset: datasetId, q, limit: 12 })}`)
        .then((r) => { if (live) { setRes(r); setError(null); setActive(0); } })
        .catch((e) => live && setError(e.message));
    }, 160);
    return () => { live = false; clearTimeout(t); };
  }, [open, datasetId, q]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const away = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const options = (res?.results ?? []).filter((r) => !exclude.has(r.person.id)).slice(0, 6);
  const toggle = () => {
    // Open towards whichever side has room, so the popover never widens its scroll container.
    const btn = btnRef.current;
    if (btn && !open) {
      const host = (btn.closest('.view') ?? document.documentElement).getBoundingClientRect();
      setAlignRight(btn.getBoundingClientRect().left + 320 > host.right);
    }
    setOpen((o) => !o);
  };
  const close = () => { setOpen(false); btnRef.current?.focus(); };
  const add = (p: PersonRef) => { onAdd(p); setQ(''); close(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(options.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && options[active]) { e.preventDefault(); add(options[active].person); }
  };

  return (
    <div className="tl-compare" ref={rootRef}>
      <button ref={btnRef} className="btn" aria-haspopup="dialog" aria-expanded={open} disabled={remaining <= 0} onClick={toggle}
        title={remaining <= 0 ? 'The comparison is full (10 people). Remove one to add another.' : undefined}>
        <UsersThree aria-hidden /> Compare with…
      </button>
      {open && (
        <div className={`tl-compare-pop ${alignRight ? 'right' : ''}`} role="dialog" aria-label="Add a person to compare">
          <label className="sr-only" htmlFor={`${listId}-in`}>Find a person to compare</label>
          <span className="input-icon"><MagnifyingGlass aria-hidden />
            <input ref={inputRef} id={`${listId}-in`} type="search" role="combobox" aria-expanded aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={options[active] ? `${listId}-${active}` : undefined}
              value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Name…" autoComplete="off" spellCheck={false} />
          </span>
          {error && <div className="callout callout-error" role="alert">{error}</div>}
          <ul className="tl-compare-list" role="listbox" id={listId} aria-label="People">
            {options.map((r, i) => (
              <li key={r.person.id} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={i === active ? 'active' : ''}
                onPointerMove={() => setActive(i)} onClick={() => add(r.person)}>
                <span className="tl-compare-name">{m.name(r.person)}</span>
                <span className="tl-compare-life"><Life p={r.person} /></span>
              </li>
            ))}
          </ul>
          {res && options.length === 0 && <p className="muted small">No one else matches.</p>}
          <p className="muted small tl-compare-foot"><span className="num">{remaining}</span> more can be added. Enter adds the highlighted person.</p>
        </div>
      )}
    </div>
  );
}
