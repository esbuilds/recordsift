import { useEffect, useRef } from 'react';
import { X } from '@phosphor-icons/react';

const ROWS: [string[], string][] = [
  [['/'], 'Search people'],
  [['0'], 'Tree checkup'],
  [['1'], 'Family graph'],
  [['2'], 'Timeline'],
  [['3'], 'Journey map'],
  [['4'], 'Research'],
  [['Esc'], 'Close the evidence card or a dialog'],
  [['?'], 'Show this list'],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="dialog dialog-sm" onClose={onClose} aria-labelledby="shortcuts-title">
      <div className="dialog-head">
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <button className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close"><X aria-hidden /></button>
      </div>
      <dl className="shortcuts">
        {ROWS.map(([keys, what]) => (
          <div key={what}><dt>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</dt><dd>{what}</dd></div>
        ))}
      </dl>
      <p className="small muted">Shortcuts are off while you type in a field.</p>
    </dialog>
  );
}
