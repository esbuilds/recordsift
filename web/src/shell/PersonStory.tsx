import { useMemo } from 'react';
import type { PersonDetail } from '../api.ts';
import { useMask } from '../privacy.tsx';
import { buildStory, datePhrase } from './story.ts';

/** One short paragraph of recorded facts. Each clause opens the evidence for the event it came from. */
export function PersonStory({ d, eventId, onEvent }: { d: PersonDetail; eventId: string | null; onEvent: (id: string | null) => void }) {
  const m = useMask();
  const clauses = useMemo(() => buildStory(d), [d]);
  if (!clauses.length) return null;
  return (
    <p className="story" aria-label="Summary of recorded facts">
      {clauses.map((c) => (
        <button key={c.key} className="story-clause" aria-pressed={c.eventId === eventId} title="Show the evidence for this" onClick={() => onEvent(c.eventId)}>
          {c.segs.map((s) => (s.k === 'text' ? s.v : s.k === 'date' ? datePhrase(s.d, m.date(s.d), s.prep, m.on) : s.k === 'place' ? m.place(s.raw) : m.nameText(s.id, s.name))).join('')}.
        </button>
      ))}
    </p>
  );
}
