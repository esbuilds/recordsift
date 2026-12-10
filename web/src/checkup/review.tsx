// The researcher's own review mark on a fact: a small flag for lists and an editor for the evidence card.
// Marks are stored on this computer, apart from the imported data (see src/core/checkup.ts).
import { useEffect, useId, useState } from 'react';
import { CheckCircle, Circle, Flag, XCircle } from '@phosphor-icons/react';
import { api } from '../api.ts';
import { useMask } from '../privacy.tsx';
import { FACT_STATUSES, FACT_STATUS_TEXT, NOTE_MAX, type FactStatus } from '../../../src/core/checkupText.ts';
import type { FactReview } from '../../../src/core/checkup.ts';
import './checkup.css';

export type { FactReview, FactStatus };
export type FactReviews = Record<string, FactReview>;

const ICON = { unreviewed: Circle, working_theory: Flag, proven: CheckCircle, disproven: XCircle } as const;

/** Status as icon plus words (never colour alone). */
export function StatusFlag({ status, hideDefault = false }: { status: FactStatus; hideDefault?: boolean }) {
  if (hideDefault && status === 'unreviewed') return null;
  const Icon = ICON[status];
  return <span className={`ck-flag ck-flag-${status}`}><Icon aria-hidden /> {FACT_STATUS_TEXT[status]}</span>;
}

/** A status select and a short note that saves when the field is left or Enter is pressed. */
export function ReviewFields<S extends string>({ label, status, note, statuses, text, onSave, busy }: {
  label: string; status: S; note: string; statuses: readonly S[]; text: Record<S, string>; busy?: boolean;
  onSave: (next: { status: S; note: string }) => void;
}) {
  const m = useMask();
  const uid = useId();
  const [draft, setDraft] = useState(note);
  useEffect(() => { setDraft(note); }, [note]);
  const commit = () => { if (draft.trim() !== note) onSave({ status, note: draft }); };
  return (
    <div className="ck-review" aria-busy={busy || undefined}>
      <label className="ck-review-field" htmlFor={`${uid}s`}>
        <span className="field-label">{label}</span>
        <select id={`${uid}s`} value={status} onChange={(e) => onSave({ status: e.target.value as S, note: draft })}>
          {statuses.map((s) => <option key={s} value={s}>{text[s]}</option>)}
        </select>
      </label>
      {m.on ? (
        // Not a <label>: the masked text is not a form control, and notes cannot be edited while they are hidden.
        <div className="ck-review-field ck-review-note">
          <span className="field-label">Your note</span>
          <span className="ck-note-masked">{note ? m.text(note) : 'none'}</span>
        </div>
      ) : (
        <label className="ck-review-field ck-review-note" htmlFor={`${uid}n`}>
          <span className="field-label">Your note <span className="muted">(kept on this computer)</span></span>
          <input id={`${uid}n`} value={draft} maxLength={NOTE_MAX} placeholder="what you checked, or what to look for…" autoComplete="off"
            onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
        </label>
      )}
    </div>
  );
}

/** Editor for one fact's mark, shown on the evidence card. */
export function FactReviewEditor({ eventId, review, onChanged }: { eventId: string; review: FactReview | undefined; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = review ?? { eventId, status: 'unreviewed' as FactStatus, note: '' };
  const save = (next: { status: FactStatus; note: string }) => {
    setBusy(true); setError(null);
    api<FactReview>('/api/checkup/fact', { method: 'PUT', body: JSON.stringify({ eventId, ...next }) })
      .then(onChanged).catch((e) => setError((e as Error).message)).finally(() => setBusy(false));
  };
  return (
    <div className="ck-fact-review">
      <p className="ck-fact-status"><StatusFlag status={cur.status} /></p>
      <ReviewFields label="Your status for this fact" status={cur.status} note={cur.note} statuses={FACT_STATUSES} text={FACT_STATUS_TEXT} onSave={save} busy={busy} />
      {error && <div className="callout callout-error" role="alert">{error}</div>}
    </div>
  );
}
