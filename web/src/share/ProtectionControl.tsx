// Three-state privacy control: Off, Hide living people (the default), Mask everyone.
// It reads and writes the shared protection level (privacy.tsx), so every export, share image and the print
// rules follow it wherever it is mounted.
import { useRef, type KeyboardEvent } from 'react';
import { PROTECTION_LABEL, type Protection } from '../mask.ts';
import { useProtection } from '../privacy.tsx';
import './share.css';

const LEVELS: Protection[] = ['off', 'living', 'all'];
const HINT: Record<Protection, string> = {
  off: 'Nothing is hidden. Exports and share images name living people.',
  living: 'Exports, share images and printed pages show possibly-living people as "Living person" with no dates or places.',
  all: 'Every name and place is replaced by a tag, on screen and in everything that leaves the app.',
};

export interface ProtectionControlProps {
  /** Level to show instead of the stored one, for example when Privacy mode on screen forces "Mask everyone". */
  value?: Protection;
  onChange?: (next: Protection) => void;
  /** Levels that cannot be chosen here, with the reason shown as their tooltip. */
  locked?: Partial<Record<Protection, string>>;
  label?: string;
}

export function ProtectionControl({ value, onChange, locked = {}, label = 'Privacy' }: ProtectionControlProps) {
  const [stored, setStored] = useProtection();
  const current = value ?? stored;
  const ref = useRef<HTMLDivElement>(null);
  const choose = (next: Protection) => { if (locked[next]) return; setStored(next); onChange?.(next); };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const open = LEVELS.filter((l) => !locked[l]);
    const next = open[(open.indexOf(current) + step + open.length) % open.length] ?? current;
    choose(next);
    ref.current?.querySelector<HTMLButtonElement>(`[data-level="${next}"]`)?.focus();
  };
  return (
    <div className="protect" ref={ref}>
      <span className="protect-label" id="protect-label">{label}</span>
      <div className="protect-options" role="radiogroup" aria-labelledby="protect-label" onKeyDown={onKey}>
        {LEVELS.map((l) => (
          <button key={l} type="button" role="radio" data-level={l} aria-checked={current === l} aria-disabled={locked[l] ? true : undefined}
            tabIndex={current === l ? 0 : -1} title={locked[l] ?? HINT[l]} onClick={() => choose(l)}>{PROTECTION_LABEL[l]}</button>
        ))}
      </div>
    </div>
  );
}

export { HINT as PROTECTION_HINT };
