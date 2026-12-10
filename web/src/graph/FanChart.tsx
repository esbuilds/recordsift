// Ancestors fan: a radial pedigree chart. One ring per generation, two parent slots per person.
// Empty slots stay empty (hatched, "not recorded"); a person who fills several slots is drawn in
// each of them with the same heavy outline and an "N lines" tag.
// Labels adapt to the room a segment has on screen (see fanLabel.ts); lineage and linked highlights are
// painted onto the rendered nodes by GraphView, so hovering never re-renders the chart.
import { memo, useEffect, useImperativeHandle, useState, type Ref, type SVGProps } from 'react';
import type { Mask } from '../privacy.tsx';
import { FAN, generationLabel, polar, ringRadii, slotAngles, type FanSlot } from './model.ts';
import { fanLabel, lineHeight, resetLabelMetrics, type LabelLine, type LabelRoom } from './fanLabel.ts';

const GAP = 1.5;
const LINK_TAG: Record<string, string> = { adopted: 'adopted', foster: 'foster', step: 'step', sealing: 'other link', other: 'other link', mixed: 'mixed link' };
const LINK_DASH: Record<string, string> = { adopted: '7 4', foster: '9 3 2 3', step: '2 4', sealing: '1 3', other: '1 3', mixed: '12 3 2 3' };
const linkKind = (pedigree: string | null) => (!pedigree ? 'birth' : pedigree.startsWith('mixed') ? 'mixed' : pedigree);
const f = (n: number) => n.toFixed(2);

function sector(ring: number, index: number) {
  const [r0, r1] = ringRadii(ring), [a0, a1] = slotAngles(ring, index);
  const ri = r0 + GAP, ro = r1 - GAP;
  const [x1, y1] = polar(ro, a0 + GAP / ro), [x2, y2] = polar(ro, a1 - GAP / ro);
  const [x3, y3] = polar(ri, a1 - GAP / ri), [x4, y4] = polar(ri, a0 + GAP / ri);
  return `M${f(x1)},${f(y1)} A${ro},${ro} 0 0 1 ${f(x2)},${f(y2)} L${f(x3)},${f(y3)} A${ri},${ri} 0 0 0 ${f(x4)},${f(y4)} Z`;
}
const arc = (r: number, a0: number, a1: number) => { const [x1, y1] = polar(r, a0), [x2, y2] = polar(r, a1); return `M${f(x1)},${f(y1)} A${r},${r} 0 0 1 ${f(x2)},${f(y2)}`; };

export interface FanProps {
  slots: FanSlot[];
  m: Mask;
  /** true when the relationship-type filter is hiding some link types, so an empty slot may be filtered rather than unrecorded */
  filtered: boolean;
  hits: Set<string>;
  /** text scale: above 1 when the chart is zoomed out, so labels stay legible and drop detail instead of shrinking */
  scale: number;
  bind: (key: string, personId: string) => SVGProps<SVGGElement>;
}

const lifeOf = (m: Mask, s: FanSlot) => `${m.short(s.node!.birth)} to ${s.node!.death ? m.short(s.node!.death) : '?'}`;
const tagsOf = (s: FanSlot) => [s.copies > 1 && `${s.copies} lines`, LINK_TAG[linkKind(s.pedigree)], s.otherFamilies > 0 && `+${s.otherFamilies} family`].filter(Boolean).join(', ');

/** Facts about a filled slot beyond the person's name and dates, in the order they are read out. */
function slotFacts(s: FanSlot, child: FanSlot['node'] | undefined, m: Mask): string[] {
  const kind = linkKind(s.pedigree);
  return [
    s.ring === 0 ? 'selected person' : `${generationLabel(-s.ring).toLowerCase()} ring`,
    s.ring > 0 && child && LINK_TAG[kind] && `link from ${m.name(child)} to this family: ${kind === 'mixed' ? s.pedigree!.replace('mixed: ', 'differs by parent, ') : s.pedigree}`,
    s.copies > 1 && `same person fills ${s.copies} slots (${s.copies} lines of descent)`,
    s.otherFamilies > 0 && `${s.otherFamilies} other parent family record(s) not drawn in the fan`,
  ].filter((x): x is string => !!x);
}

function useFontsReady() {
  const [, bump] = useState(0);
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => { if (live) { resetLabelMetrics(); bump((n) => n + 1); } });
    return () => { live = false; };
  }, []);
}

export const FanChart = memo(function FanChart({ slots, m, filtered, hits, scale, bind }: FanProps) {
  useFontsReady();
  const byKey = new Map(slots.map((s) => [s.key, s]));

  return (
    <g className="fan">
      {slots.map((s) => {
        if (s.ring === 0 || s.node) return null;
        const child = byKey.get(s.key.slice(0, -1))?.node;
        // filteredParents (from /api/graph) separates "hidden by the filter" from "not recorded".
        const base = s.key.slice(0, -1);
        const empties = [byKey.get(base + '0'), byKey.get(base + '1')].filter((x) => x && !x.node).length;
        const hidden = filtered ? child?.filteredParents ?? 0 : 0;
        const why = s.empty === 'not loaded' ? 'not loaded in this view' : hidden >= empties && hidden > 0 ? 'hidden by the relationship type filter' : hidden > 0 ? 'not recorded, or hidden by the relationship type filter' : 'not recorded';
        if (!child) return <path key={s.key} className="fan-empty unknown" d={sector(s.ring, s.index)} aria-hidden="true"><title>Not recorded</title></path>;
        const label = `Parent of ${m.name(child)}: ${why}`;
        return <path key={s.key} className={`fan-empty ${s.empty === 'not loaded' ? 'unloaded' : ''}`} d={sector(s.ring, s.index)} role="img" aria-label={label}><title>{label}</title></path>;
      })}
      {slots.map((s) => {
        if (!s.node) return null;
        const n = s.node, kind = linkKind(s.pedigree);
        const cls = `fan-seg dimmable ${s.ring === 0 ? 'focus' : ''} ${s.copies > 1 ? 'repeat' : ''} ${LINK_TAG[kind] ? 'linked' : ''} ${hits.has(n.id) ? 'hit' : ''}`;
        const child = byKey.get(s.key.slice(0, -1))?.node;
        // The accessible name always carries the full (masked) name, whatever the visible label is cut down to.
        const label = `${m.name(n)}, ${m.life(n)}, ${slotFacts(s, child, m).join(', ')}`;
        return (
          <g key={s.key} className={cls} role="button" aria-label={label} {...bind(s.key, n.id)}>
            {s.ring === 0 ? <circle className="fan-shape" r={FAN.r0 - GAP} /> : <path className="fan-shape" d={sector(s.ring, s.index)} strokeDasharray={LINK_DASH[kind]} />}
            <SlotText s={s} name={m.name(n)} masked={m.on} life={lifeOf(m, s)} tags={tagsOf(s)} scale={scale} />
          </g>
        );
      })}
    </g>
  );
});

const BASE_SIZES: Record<'arc' | 'radial' | 'outer', [number, number, number]> = { arc: [12.5, 10, 10], radial: [11, 10, 10], outer: [10, 9, 9] };

const SHRINK = [1, 0.85, 0.72];
type Room = Omit<LabelRoom, 'name' | 'masked' | 'life' | 'tags' | 'sizes'>;

function SlotText({ s, name, masked, life, tags, scale }: { s: FanSlot; name: string; masked: boolean; life: string; tags: string; scale: number }) {
  const base = BASE_SIZES[s.ring <= FAN.arcRings ? 'arc' : s.ring >= 6 ? 'outer' : 'radial'];
  /** A long name first tries slightly smaller text to stay whole (never below the base size), then steps down the ladder. */
  const label = (room: (sizes: [number, number, number]) => Room, shownTags = tags) => {
    let first: ReturnType<typeof fanLabel> | null = null;
    for (const k of SHRINK) {
      const sizes = base.map((v) => v * Math.max(1, scale * k)) as [number, number, number];
      const r = fanLabel({ name, masked, life, tags: shownTags, sizes, ...room(sizes) });
      if (r.level === 'full') return r.lines;
      first ??= r;
      if (scale * k <= 1) break;
    }
    return first!.lines;
  };
  const text = (l: LabelLine, i: number, y: number) => <text key={i} className={l.cls} style={{ fontSize: `${f(l.size)}px` }} textAnchor="middle" y={f(y)}>{l.text}</text>;
  /** Lines stacked top to bottom and centred on y = 0. */
  const stack = (lines: LabelLine[]) => {
    const total = lines.reduce((h, l) => h + lineHeight(l.size), 0);
    let top = -total / 2;
    return lines.map((l, i) => { const y = top + l.size * 0.92; top += lineHeight(l.size); return text(l, i, y); });
  };

  if (s.ring === 0) {
    // Lines are chords of the circle: the room along a line depends on how far it sits from the centre.
    const R = FAN.r0 - GAP - 6, thick = 2 * R - 22;
    return <>{stack(label((sizes) => {
      // The stack is centred, so offsets are measured from the top of a typical three-line label.
      const half = Math.min(thick, lineHeight(sizes[0] + sizes[1] + sizes[2])) / 2;
      return { thick, len: (offset, size) => { const y = Math.max(Math.abs(offset - half), Math.abs(offset + lineHeight(size) - half)); return 2 * Math.sqrt(Math.max(0, R * R - y * y)); } };
    }, tags || 'Selected'))}</>;
  }
  const [r0, r1] = ringRadii(s.ring), [a0, a1] = slotAngles(s.ring, s.index);
  if (s.ring <= FAN.arcRings) {
    // Text follows the arc, outermost line first. Inner lines sit on a shorter arc, so each has its own room.
    const pad = 9, thick = r1 - r0 - 2 * pad;
    const radius = (offset: number, size: number) => r1 - pad - offset - size * 0.82;
    const lines = label(() => ({ thick, len: (offset, size) => radius(offset, size) * (a1 - a0) - 14 }));
    let used = 0;
    return (
      <>
        {lines.map((l, i) => {
          const r = radius(used, l.size);
          used += lineHeight(l.size);
          const id = `fan-${s.key}-${i}`;
          return (
            <g key={i}>
              <path id={id} className="fan-guide" d={arc(r, a0, a1)} />
              <text className={l.cls} style={{ fontSize: `${f(l.size)}px` }} textAnchor="middle"><textPath href={`#${id}`} startOffset="50%">{l.text}</textPath></text>
            </g>
          );
        })}
      </>
    );
  }
  // Outer rings: text runs along the radius. The rotation stays within a quarter turn either way,
  // so it reads left to right on both halves and is never upside down.
  const am = (a0 + a1) / 2, [x, y] = polar((r0 + r1) / 2, am), deg = (am * 180) / Math.PI;
  const turn = am >= 0 ? deg - 90 : deg + 90;
  const lines = label(() => ({ thick: (r0 + GAP) * (a1 - a0) - 2 * GAP - 4, len: () => r1 - r0 - 14 }));
  return <g transform={`translate(${f(x)},${f(y)}) rotate(${f(Math.max(-90, Math.min(90, turn)))})`}>{stack(lines)}</g>;
}

export interface FanDetailHandle { show: (key: string, x: number, y: number) => void; hide: () => void }

/** Detail card for the segment under the pointer or keyboard focus. Holds its own state so the chart does not re-render. */
export function FanDetail({ ref, slots, m }: { ref: Ref<FanDetailHandle>; slots: FanSlot[]; m: Mask }) {
  const [at, setAt] = useState<{ key: string; x: number; y: number } | null>(null);
  useImperativeHandle(ref, () => ({ show: (key, x, y) => setAt({ key, x, y }), hide: () => setAt(null) }), []);
  const s = at && slots.find((q) => q.key === at.key);
  if (!at || !s?.node) return null;
  const n = s.node;
  const child = slots.find((q) => q.key === s.key.slice(0, -1))?.node;
  const left = Math.min(at.x + 14, window.innerWidth - 288);
  const top = at.y + 190 > window.innerHeight ? at.y - 150 : at.y + 16;
  return (
    <div className="tooltip fan-detail" role="tooltip" style={{ left, top }}>
      <strong>{m.name(n)}</strong>
      <dl>
        <div><dt>Born</dt><dd className="num">{m.date(n.birth)}</dd></div>
        <div><dt>Died</dt><dd className={n.death ? 'num' : 'muted'}>{n.death ? m.date(n.death) : 'not recorded'}</dd></div>
      </dl>
      <ul>{slotFacts(s, child, m).map((t) => <li key={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</li>)}</ul>
      <div className="muted">Select to open this person.</div>
    </div>
  );
}
