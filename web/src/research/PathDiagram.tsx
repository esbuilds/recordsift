// Relationship path diagram: common ancestor(s) at the top, one column per line of descent, the two
// compared people at the bottom of their columns. Rows are generations below the common ancestor, so a
// cousin once removed sits one row lower than the other person. Every name and year goes through the mask.
import type { PersonRef, Relationship } from '../api.ts';
import { useMask } from '../privacy.tsx';

type Connection = Relationship['relationships'][number];

export const NODE_W = 190;
export const NODE_H = 46;
export const ROW_GAP = 36;
const COL_GAP = 28;
export const PAD = 2;
const CAPTION_H = 18;

export const LINK_TEXT: Record<string, string> = {
  birth: 'birth', unspecified: 'type not stated', adopted: 'adopted', step: 'step', foster: 'foster', sealing: 'sealing', other: 'other',
};
// Dash pattern carries the link type together with the text label, never colour alone.
export const DASH: Record<string, string | undefined> = {
  birth: undefined, unspecified: undefined, adopted: '6 4', step: '2 4', foster: '8 3 2 3', sealing: '10 4', other: '10 4',
};

const clip = (s: string, n = 25) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** One person box. A keyboard-operable button that opens the person. `name` and `life` arrive already masked. */
export function PersonNode({ x, y, name, life, role, end, onOpen }: { x: number; y: number; name: string; life: string; role?: string | null; end?: boolean; onOpen: () => void }) {
  return (
    <g
      className={`rs-node ${end ? 'rs-node-end' : ''}`} transform={`translate(${x} ${y})`} role="button" tabIndex={0}
      aria-label={`Open ${name}${role ? `, ${role}` : ''}. ${life}`}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
    >
      <title>{name}</title>
      <rect width={NODE_W} height={NODE_H} rx={6} />
      <text className="rs-node-name" x={10} y={19}>{clip(name)}</text>
      <text className="rs-node-life" x={10} y={36}>{life}</text>
    </g>
  );
}

interface Placed { id: string; x: number; row: number; role?: 'a' | 'b' | 'ancestor' }
interface Link { x: number; y1: number; y2: number; type: string }

export function PathDiagram({ rel, a, b, people, onSelect }: {
  rel: Connection; a: PersonRef; b: PersonRef; people: Record<string, PersonRef>; onSelect: (id: string) => void;
}) {
  const m = useMask();
  const dA = rel.generationsFromA, dB = rel.generationsFromB;
  // Steps 0..dA-1 climb from A to the ancestor; the rest descend to B. Each line is listed top-down here.
  const up = rel.steps.slice(0, dA);
  const down = rel.steps.slice(dA);
  const lineA = up.map((s) => ({ id: s.from, type: s.pedigree ?? 'unspecified' })).reverse();
  const lineB = down.map((s) => ({ id: s.to, type: s.pedigree ?? 'unspecified' }));
  const columns = [lineA, lineB].filter((c) => c.length > 0);
  const ancestors = rel.commonAncestors;

  const width = (columns.length === 2 || ancestors.length === 2 ? NODE_W * 2 + COL_GAP : NODE_W) + PAD * 2;
  const top = PAD + (dA > 0 && dB > 0 ? CAPTION_H : 0);
  const rowY = (row: number) => top + row * (NODE_H + ROW_GAP);
  const rows = Math.max(dA, dB) + 1;
  const height = rowY(rows - 1) + NODE_H + PAD;
  const mid = width / 2;
  const colX = columns.length === 2 ? [PAD, PAD + NODE_W + COL_GAP] : [mid - NODE_W / 2];

  const nodes: Placed[] = [];
  if (ancestors.length === 2) ancestors.forEach((c, i) => nodes.push({ id: c.id, x: PAD + i * (NODE_W + COL_GAP), row: 0, role: 'ancestor' }));
  else if (ancestors[0]) nodes.push({ id: ancestors[0].id, x: mid - NODE_W / 2, row: 0, role: 'ancestor' });
  const links: Link[] = [];
  const barY = rowY(0) + NODE_H + 12;
  columns.forEach((col, ci) => {
    const cx = colX[ci] + NODE_W / 2;
    col.forEach((n, i) => {
      nodes.push({ id: n.id, x: colX[ci], row: i + 1 });
      // The first link of a column starts at the split bar under the ancestors.
      links.push({ x: cx, y1: i === 0 ? (columns.length === 2 ? barY : rowY(0) + NODE_H) : rowY(i) + NODE_H, y2: rowY(i + 1), type: n.type });
    });
  });
  for (const n of nodes) {
    if (n.id === a.id) n.role = n.role ?? 'a';
    if (n.id === b.id) n.role = n.role ?? 'b';
  }

  const ref = (id: string): PersonRef | undefined => people[id] ?? (id === a.id ? a : id === b.id ? b : ancestors.find((c) => c.id === id));
  const nameOf = (id: string) => { const p = ref(id); return p ? m.name(p) : m.nameText(id, id); };
  const lifeOf = (id: string) => {
    const p = ref(id);
    return p ? `b. ${m.short(p.birth)}, d. ${p.death ? m.short(p.death) : 'not recorded'}` : '';
  };
  const nonBirth = [...new Set(links.map((l) => l.type).filter((t) => t !== 'birth'))];
  const summary = `Path diagram. ${ancestors.length ? `${ancestors.length > 1 ? 'Common ancestors' : dA > 0 && dB > 0 ? 'Common ancestor' : 'Ancestor'} at the top: ${ancestors.map((c) => m.name(c)).join(' and ')}. ` : ''}`
    + `${m.name(a)} is ${dA} generation${dA === 1 ? '' : 's'} below, ${m.name(b)} is ${dB} generation${dB === 1 ? '' : 's'} below. `
    + (nonBirth.length ? `Link types other than birth on this path: ${nonBirth.map((t) => LINK_TEXT[t] ?? t).join(', ')}.` : 'Every link on this path is recorded as birth.');

  return (
    <div className="rs-diagram-wrap">
      <svg className="rs-diagram" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={summary}>
        {dA > 0 && dB > 0 && <text className="rs-caption" x={mid} y={PAD + 11} textAnchor="middle">{ancestors.length > 1 ? 'Common ancestors' : 'Common ancestor'}</text>}
        <g aria-hidden="true">
          {ancestors.length === 2 && <line className="rs-edge" x1={PAD + NODE_W} y1={rowY(0) + NODE_H / 2} x2={PAD + NODE_W + COL_GAP} y2={rowY(0) + NODE_H / 2} />}
          {columns.length === 2 && (
            <>
              <line className="rs-edge" x1={mid} y1={rowY(0) + (ancestors.length === 2 ? NODE_H / 2 : NODE_H)} x2={mid} y2={barY} />
              <line className="rs-edge" x1={colX[0] + NODE_W / 2} y1={barY} x2={colX[1] + NODE_W / 2} y2={barY} />
            </>
          )}
          {links.map((l, i) => (
            <g key={i}>
              <line className={`rs-edge rs-edge-${l.type}`} x1={l.x} y1={l.y1} x2={l.x} y2={l.y2} strokeDasharray={DASH[l.type]} />
              {l.type !== 'birth' && <text className="rs-link-label" x={l.x + 7} y={(l.y1 + l.y2) / 2 + 4}>{LINK_TEXT[l.type] ?? l.type}</text>}
            </g>
          ))}
        </g>
        {nodes.map((n) => {
          const role = n.role === 'a' ? 'selected person' : n.role === 'b' ? 'compared person' : n.role === 'ancestor' ? (dA > 0 && dB > 0 ? 'common ancestor' : 'ancestor') : null;
          return <PersonNode key={n.id} x={n.x} y={rowY(n.row)} name={nameOf(n.id)} life={lifeOf(n.id)} role={role} end={n.id === a.id || n.id === b.id} onOpen={() => onSelect(n.id)} />;
        })}
      </svg>
    </div>
  );
}
