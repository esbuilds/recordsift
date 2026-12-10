import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CalendarBlank, CaretRight, ChartBar, MapTrifold, TreeStructure, WarningCircle, X } from '@phosphor-icons/react';
import { api, isMissing, qs, reducedMotion, KIND_TEXT, type PersonDetail, type PersonRef } from './api.ts';
import { Life, useMask } from './privacy.tsx';
import type { Tab } from './App.tsx';
import { PersonStory } from './shell/PersonStory.tsx';
import { hoverProps, paintLinked, useHoverLink } from './shell/hover.tsx';
import { InspectorSkeleton } from './shell/Skeletons.tsx';
import type { Citation, Event } from '../../src/shared/types.ts';
import { FactReviewEditor, StatusFlag, type FactReviews } from './checkup/review.tsx';

type Sources = Record<string, { title?: string; author?: string; text?: string; repository?: string }>;
type Evidence = { event: Event; citations: Citation[]; sources: Sources; originalLines: string[]; originalLineNumber: number; hasCitations: boolean };

const PED_TEXT: Record<string, string> = { birth: 'birth', adopted: 'adoptive', foster: 'foster', step: 'step', sealing: 'sealing', other: 'other', unspecified: 'type not stated' };

function Section({ title, count, open = false, children }: { title: string; count?: number; open?: boolean; children: ReactNode }) {
  return (
    <details className="section" open={open}>
      <summary><CaretRight className="disclosure" aria-hidden /> {title}{count !== undefined && <span className="count num">{count}</span>}</summary>
      <div className="section-body">{children}</div>
    </details>
  );
}

export function Inspector({ personId, eventId, onSelect, onEvent, onTab, placesVersion, onLoaded, onMissing, reviewVersion = 0, onReviewChanged }: {
  personId: string; eventId: string | null; onSelect: (id: string) => void; onEvent: (id: string | null) => void; onTab: (t: Tab) => void; placesVersion: number;
  /** Called with the person once their record has loaded (feeds the recently viewed list). */
  onLoaded?: (ref: PersonRef) => void;
  /** Called when the server says this person id does not exist. */
  onMissing?: () => void;
  /** Bumped when a review mark changes anywhere in the app; `onReviewChanged` reports a change made here. */
  reviewVersion?: number;
  onReviewChanged?: () => void;
}) {
  const m = useMask();
  const [d, setD] = useState<PersonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ev, setEv] = useState<Evidence | null>(null);
  // The researcher's own status per fact. Loaded apart from the record so a failure here never hides the record.
  const [reviews, setReviews] = useState<{ personId: string; map: FactReviews } | null>(null);
  const [localReview, setLocalReview] = useState(0);

  const root = useRef<HTMLDivElement>(null);
  // Linked highlight: an event row answers to its event or place, a relative's link to that person.
  const { set: setHover } = useHoverLink('inspector', (h) => paintLinked(root.current, h));
  const card = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    api<PersonDetail>(`/api/person/${encodeURIComponent(personId)}`)
      .then((r) => { if (live) { setD(r); onLoaded?.(r.person.ref); } })
      .catch((e) => { if (!live) return; if (isMissing(e) && onMissing) onMissing(); else setError(e.message); });
    return () => { live = false; };
  }, [personId, placesVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    api<{ personId: string; reviews: FactReviews }>(`/api/checkup/facts?${qs({ person: personId })}`)
      .then((r) => { if (live) setReviews({ personId: r.personId, map: r.reviews }); }).catch(() => { if (live) setReviews(null); });
    return () => { live = false; };
  }, [personId, reviewVersion, localReview]);
  useEffect(() => {
    if (!eventId) return setEv(null);
    let live = true;
    api<Evidence>(`/api/evidence?${qs({ event: eventId })}`).then((r) => live && setEv(r)).catch((e) => { if (!live) return; setEv(null); if (isMissing(e)) onEvent(null); });
    return () => { live = false; };
  }, [eventId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new person starts at the top of the panel; a newly opened evidence card is brought into view.
  const loadedId = d?.person.id;
  useEffect(() => { root.current?.closest('.col-inspector')?.scrollTo({ top: 0 }); }, [loadedId]);
  const shownEvent = ev?.event.id;
  // When the columns are stacked the card is usually a long way below what was tapped, so it goes to the top of the screen.
  useEffect(() => { if (shownEvent) card.current?.scrollIntoView({ block: matchMedia('(max-width: 1180px)').matches ? 'start' : 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); }, [shownEvent]);

  if (error) return <div className="callout callout-error" role="alert">{error}</div>;
  if (!d) return <InspectorSkeleton />;
  // While the next person loads, the previous one stays in place (dimmed after a short delay) so the panel does not jump.
  const stale = d.person.id !== personId;
  const p = d.person;
  const PersonLink = ({ id, name }: { id: string; name: string }) => <button className="link" data-hl-person={id} onClick={() => onSelect(id)} {...hoverProps(setHover, { source: 'inspector', personIds: [id] })}>{m.nameText(id, name)}</button>;
  const famEvents = d.family.partnerships.flatMap((f) => f.events.map((e) => ({ ...e, partner: f.partners[0] })));
  const events = [...p.events, ...famEvents].sort((a, b) => (a.date?.lo ?? a.date?.hi ?? 9e9) - (b.date?.lo ?? b.date?.hi ?? 9e9));
  const conflictIds = new Set(d.conflicts.flatMap((c) => c.eventIds));
  const marks = reviews?.personId === p.id ? reviews.map : {};
  const reviewChanged = () => { setLocalReview((v) => v + 1); onReviewChanged?.(); };
  const list = (xs: { person: { id: string; name: string } }[]) => xs.map((s, i) => <span key={s.person.id}>{i ? ', ' : ''}<PersonLink id={s.person.id} name={s.person.name} /></span>);

  return (
    <div className="inspector" ref={root} aria-busy={stale} data-stale={stale || undefined}>
      {ev && events.some((x) => x.id === ev.event.id) && (
        <section className="evidence-card" ref={card} aria-label="Selected event evidence">
          <div className="evidence-head">
            <h3>{m.event(ev.event)}</h3>
            <button className="icon-btn" onClick={() => onEvent(null)} aria-label="Close evidence"><X aria-hidden /></button>
          </div>
          <p className="evidence-when"><DateText e={ev.event} />{ev.event.place && <span>{m.place(ev.event.place.raw)}</span>}</p>
          {ev.event.date?.note && <p className="small muted">Date note: {m.dateLabel(ev.event.date.note)}</p>}
          {ev.event.date?.phrase && <p className="small muted">Date phrase as written: {m.text(ev.event.date.phrase)}</p>}
          {!ev.hasCitations && <p className="warn-line"><WarningCircle aria-hidden /> No source is cited for this fact in the imported file.</p>}
          <Citations list={ev.citations} sources={ev.sources} />
          <FactReviewEditor eventId={ev.event.id} review={marks[ev.event.id]} onChanged={reviewChanged} />
          <details className="raw-toggle"><summary><CaretRight className="disclosure" aria-hidden /> Original lines from line <span className="num">{ev.originalLineNumber}</span></summary><pre className="raw">{m.on ? '[hidden in privacy mode]' : ev.originalLines.join('\n')}</pre></details>
        </section>
      )}

      <header className="person-head">
        <h2>{m.name(p.ref)}</h2>
        <p className="life"><Life p={p.ref} /></p>
        <PersonStory d={d} eventId={eventId} onEvent={onEvent} />
        <p className="meta">{p.sex.length ? `Sex recorded as ${p.sex.join(' / ')}` : 'Sex not recorded'}{m.on ? '' : <>, record <code>{p.xref}</code></>}</p>
        <div className="view-links" role="group" aria-label="Open in view">
          <button className="btn btn-sm" onClick={() => onTab('graph')}><TreeStructure aria-hidden /> Graph</button>
          <button className="btn btn-sm" onClick={() => onTab('timeline')}><CalendarBlank aria-hidden /> Timeline</button>
          <button className="btn btn-sm" onClick={() => onTab('map')}><MapTrifold aria-hidden /> Map</button>
          <button className="btn btn-sm" onClick={() => onTab('research')}><ChartBar aria-hidden /> Research</button>
        </div>
      </header>

      {(d.conflicts.length > 0 || d.incomplete.length > 0) && (
        <section className="attention callout callout-warn">
          <h3><WarningCircle aria-hidden weight="bold" /> Needs attention</h3>
          <ul>
            {d.conflicts.map((c, i) => <li key={i}><strong>{c.fact}</strong> has {c.values.length} different recorded values: {c.values.map((v) => (m.on ? m.dateLabel(v.split(',')[0]) : v)).join(' | ')}. All are kept.</li>)}
            {d.incomplete.map((t, i) => <li key={`i${i}`}>{t}</li>)}
          </ul>
        </section>
      )}

      <Section title="Events" count={events.length} open>
        <ol className="events">
          {events.map((e) => (
            <li key={e.id} className={`${e.id === eventId ? 'selected' : ''} ${conflictIds.has(e.id) ? 'conflict' : ''}`} data-hl-event={e.id} data-hl-place={e.place?.id}>
              <button className="event-btn" onClick={() => onEvent(e.id)} aria-pressed={e.id === eventId}
                {...hoverProps(setHover, { source: 'inspector', eventId: e.id, placeId: e.place?.id ?? null, personIds: 'partner' in e && e.partner ? [p.id, (e.partner as { id: string }).id] : [p.id] })}>
                <span className="ev-date"><DateText e={e} /></span>
                <span className="ev-body">
                  <span className="ev-label">{m.event(e)}{'partner' in e && e.partner ? ` with ${m.name(e.partner as { id: string; name: string })}` : ''}{e.value && !m.on ? `: ${e.value}` : ''}</span>
                  {e.place && <span className="ev-place">{m.place(e.place.raw)}{d.places[e.place.id]?.lat == null && <span className="muted"> (no coordinates)</span>}</span>}
                  <StatusFlag status={marks[e.id]?.status ?? 'unreviewed'} hideDefault />
                </span>
                <span className={`cite-count ${e.citations.length ? '' : 'none'}`}>{e.citations.length ? `${e.citations.length} source${e.citations.length > 1 ? 's' : ''}` : 'no source'}</span>
              </button>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Family" open>
        <dl className="family">
          <div><dt>Parents</dt>
            <dd>{d.family.parents.length ? d.family.parents.map((x) => <div key={x.person.id + x.familyId}><PersonLink id={x.person.id} name={x.person.name} /> <span className={`ped ped-${x.pedigree}`}>{PED_TEXT[x.pedigree]}</span></div>) : <span className="muted">None recorded</span>}
              {d.family.parentFamilies.some((f) => f.explicitUnknown.some((t) => t === 'HUSB' || t === 'WIFE')) && <div className="small muted">The file states that a parent exists but is unknown.</div>}</dd></div>
          <div><dt>Partners</dt>
            <dd>{d.family.partnerships.length ? d.family.partnerships.map((f) => (
              <div key={f.familyId} className="partnership">
                {f.partners.length ? f.partners.map((q) => <PersonLink key={q.id} id={q.id} name={q.name} />) : <span className="muted">{f.explicitUnknown.some((t) => t === 'HUSB' || t === 'WIFE') ? 'Partner stated as unknown in the file' : 'Partner not recorded'}</span>}
                {f.events.filter((e) => e.tag === 'MARR').map((e) => <span key={e.id} className="muted small">, married <span className="num">{m.date(e.date)}</span></span>)}
                {f.explicitUnknown.includes('CHIL') && <div className="children muted">The file lists a child without a record.</div>}
                {f.children.length > 0 && <div className="children">Children: {f.children.map((c, i) => <span key={c.person.id}>{i ? ', ' : ''}<PersonLink id={c.person.id} name={c.person.name} />{c.links.some((l) => l.pedigree !== 'unspecified' && l.pedigree !== 'birth') && <span className="ped">{[...new Set(c.links.map((l) => PED_TEXT[l.pedigree]))].join(' / ')}</span>}</span>)}</div>}
              </div>
            )) : <span className="muted">None recorded</span>}</dd></div>
          <div><dt>Siblings</dt>
            <dd>{d.family.siblings.length || d.family.halfSiblings.length ? <>
              {list(d.family.siblings)}
              {d.family.halfSiblings.length > 0 && <div className="small">Through another family of a parent: {list(d.family.halfSiblings)}</div>}
            </> : <span className="muted">None recorded</span>}</dd></div>
        </dl>
      </Section>

      <Section title="Names" count={p.names.length}>
        <ul className="plain names">
          {p.names.map((n) => <li key={n.id}>{m.on ? (n.primary ? m.name(p.ref) : 'Alternate name (hidden)') : n.full} <span className="muted small">{n.primary ? 'primary' : n.type ?? 'alternate'}{n.citations.length ? `, ${n.citations.length} citation${n.citations.length > 1 ? 's' : ''}` : ''}</span></li>)}
        </ul>
      </Section>

      {p.notes.length > 0 && (
        <Section title="Notes" count={p.notes.length}>
          <p className="small muted">Imported text, shown as plain text. It is never run or rendered as HTML.</p>
          {p.notes.map((n, i) => <p key={i} className="note-text">{m.text(n)}</p>)}
        </Section>
      )}
      {p.citations.length > 0 && <Section title="General citations" count={p.citations.length}><Citations list={p.citations} sources={d.sources} /></Section>}
      {p.extras.length > 0 && (
        <Section title="Imported fields not interpreted" count={p.extras.length}>
          <ul className="plain small extras">{p.extras.map((x, i) => <li key={i}><code>{x.path}</code> {m.text(x.value)} <span className="muted num">line {x.line}</span></li>)}</ul>
        </Section>
      )}
      <Section title="Provenance and original record">
        <p className="small">{d.provenance.datasetKind === 'demo' ? 'Demo data' : m.on ? 'Imported tree' : `${d.provenance.datasetName} (${d.provenance.fileName})`}, imported {new Date(d.provenance.importedAt).toLocaleString()}. Record starts at line <span className="num">{d.provenance.line}</span>.</p>
        <pre className="raw">{m.on ? '[hidden in privacy mode]' : d.provenance.raw}</pre>
      </Section>
    </div>
  );

  function Citations({ list, sources }: { list: Citation[]; sources: Sources }) {
    if (!list.length) return null;
    return (
      <ul className="citations">
        {list.map((c) => {
          const s = c.sourceId ? sources[c.sourceId] : null;
          return (
            <li key={c.id}>
              <div className="src-title">{s ? m.text(s.title) || 'Untitled source' : c.sourceXref ? `Missing source ${c.sourceXref}` : 'Inline citation'}</div>
              {c.page && <div className="small">Where in source: {m.text(c.page)}</div>}
              {c.quality && <div className="small muted">Quality as recorded (QUAY): <span className="num">{c.quality}</span></div>}
              {c.text && <div className="note-text small">{m.text(c.text)}</div>}
              {s?.repository && <div className="small muted">Held at {m.text(s.repository)}</div>}
            </li>
          );
        })}
      </ul>
    );
  }
}

export function DateText({ e }: { e: Pick<Event, 'date'> }) {
  const m = useMask();
  const k = e.date?.kind ?? 'unknown';
  const note = k === 'exact' || k === 'approximate' || k === 'before' || k === 'after' || k === 'period' || k === 'range' ? '' : KIND_TEXT[k];
  return <span className={`date date-${k}`}><span className="num">{m.date(e.date)}</span>{note && <span className="kind">{note}</span>}</span>;
}
