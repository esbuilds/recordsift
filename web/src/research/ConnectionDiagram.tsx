// Diagram of one connecting path (partner, in-law, step or shared-descendant connections). The path is drawn
// as recorded, step by step: a parent sits one row above its child, partners sit side by side on one row.
// Partner links are a double horizontal line with a text label; parent and child links are single vertical
// lines whose dash pattern and label give the recorded link type, as in PathDiagram. Names and years are masked.
import type { PersonRef, Relationship } from '../api.ts';
import { useMask } from '../privacy.tsx';
import { DASH, LINK_TEXT, NODE_H, NODE_W, PAD, PersonNode, ROW_GAP } from './PathDiagram.tsx';
import { placePath } from './layout.ts';

type Path = Relationship['connectingPaths'][number];

const PARTNER_COL_GAP = 76; // wide enough for the "partners" label
const TURN_COL_GAP = 28; // same as PathDiagram
const BAR_DROP = 12; // where a line turns below a parent, matching the split bar in PathDiagram
const PARTNER_GAP = 4;
const TURN_OFFSET = 10; // a turning line meets the shared person beside the straight line, so both dash patterns stay readable

export function ConnectionDiagram({ path, a, b, people, onSelect }: {
  path: Path; a: PersonRef; b: PersonRef; people: Record<string, PersonRef>; onSelect: (id: string) => void;
}) {
  const m = useMask();
  const placed = placePath(path.steps);
  if (!placed.length) return null;
  const cols = Math.max(...placed.map((p) => p.col)) + 1;
  const rows = Math.max(...placed.map((p) => p.level)) + 1;
  // The gap before a column is wide when a partner link crosses it, narrow when the path only turns there.
  const colX = [PAD];
  path.steps.forEach((s, i) => {
    if (placed[i + 1].col !== placed[i].col) colX.push(colX[colX.length - 1] + NODE_W + (s.relation === 'partner' ? PARTNER_COL_GAP : TURN_COL_GAP));
  });
  const width = colX[cols - 1] + NODE_W + PAD;
  const height = rows * NODE_H + (rows - 1) * ROW_GAP + PAD * 2;
  const x = (col: number) => colX[col];
  const y = (level: number) => PAD + level * (NODE_H + ROW_GAP);
  const cx = (col: number) => x(col) + NODE_W / 2;

  const ref = (id: string): PersonRef | undefined => people[id] ?? (id === a.id ? a : id === b.id ? b : undefined);
  const nameOf = (id: string) => { const p = ref(id); return p ? m.name(p) : m.nameText(id, id); };
  const lifeOf = (id: string) => {
    const p = ref(id);
    return p ? `b. ${m.short(p.birth)}, d. ${p.death ? m.short(p.death) : 'not recorded'}` : '';
  };

  const edges = path.steps.map((s, i) => {
    const from = placed[i], to = placed[i + 1];
    if (s.relation === 'partner') {
      const mid = y(from.level) + NODE_H / 2;
      const x1 = x(from.col) + NODE_W, x2 = x(to.col);
      return { kind: 'partner' as const, x1, x2, mid };
    }
    const type = s.pedigree ?? 'unspecified';
    const [upper, lower] = from.level < to.level ? [from, to] : [to, from];
    const y1 = y(upper.level) + NODE_H, y2 = y(lower.level);
    const label = type !== 'birth' ? LINK_TEXT[type] ?? type : null;
    const line = (d: string, at: { lx: number; ly: number; anchor: 'start' | 'end' }) => ({ kind: 'line' as const, d, type, label, ...at });
    // When the next step climbs from this child to its other parent, that line arrives just right of this one, so the label goes left.
    const crowded = to === lower && path.steps[i + 1]?.relation === 'parent';
    const beside = (col: number) => (crowded ? { lx: cx(col) - 7, ly: y2 - 9, anchor: 'end' as const } : { lx: cx(col) + 7, ly: y2 - 9, anchor: 'start' as const });
    if (upper.col === lower.col) return line(`M${cx(upper.col)} ${y1}V${y2}`, beside(upper.col));
    // The path turns here: down from the parent to a bar, across, then down to the child. The end at the person
    // the two lines share is moved sideways so it does not cover the other line.
    const bar = y1 + BAR_DROP;
    if (to === lower) return line(`M${cx(upper.col) + TURN_OFFSET} ${y1}V${bar}H${cx(lower.col)}V${y2}`, beside(lower.col));
    return line(`M${cx(upper.col)} ${y1}V${bar}H${cx(lower.col) + TURN_OFFSET}V${y2}`, { lx: cx(upper.col) + 7, ly: y1 + 10, anchor: 'start' });
  });

  const partnerPairs = path.steps.filter((s) => s.relation === 'partner').map((s) => `${nameOf(s.from)} and ${nameOf(s.to)}`);
  const nonBirth = [...new Set(path.steps.filter((s) => s.relation !== 'partner').map((s) => s.pedigree ?? 'unspecified').filter((t) => t !== 'birth'))];
  const summary = `Connection diagram, calculated from the recorded links. ${placed.length} people from ${m.name(a)} to ${m.name(b)}: ${placed.map((p) => nameOf(p.id)).join(', ')}. `
    + (partnerPairs.length ? `Partner links: ${partnerPairs.join('; ')}. ` : '')
    + (nonBirth.length ? `Parent and child link types other than birth: ${nonBirth.map((t) => LINK_TEXT[t] ?? t).join(', ')}.` : path.steps.some((s) => s.relation !== 'partner') ? 'Every parent and child link on this path is recorded as birth.' : '');

  return (
    <div className="rs-diagram-wrap">
      <svg className="rs-diagram" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={summary}>
        <g aria-hidden="true">
          {edges.map((e, i) => e.kind === 'partner' ? (
            <g key={i}>
              <line className="rs-edge rs-edge-partner" x1={e.x1} y1={e.mid - PARTNER_GAP / 2} x2={e.x2} y2={e.mid - PARTNER_GAP / 2} />
              <line className="rs-edge rs-edge-partner" x1={e.x1} y1={e.mid + PARTNER_GAP / 2} x2={e.x2} y2={e.mid + PARTNER_GAP / 2} />
              <text className="rs-link-label" x={(e.x1 + e.x2) / 2} y={e.mid - 9} textAnchor="middle">partners</text>
            </g>
          ) : (
            <g key={i}>
              <path className={`rs-edge rs-edge-${e.type}`} d={e.d} strokeDasharray={DASH[e.type]} />
              {e.label && <text className="rs-link-label" x={e.lx} y={e.ly} textAnchor={e.anchor}>{e.label}</text>}
            </g>
          ))}
        </g>
        {placed.map((p, i) => (
          <PersonNode
            key={p.id} x={x(p.col)} y={y(p.level)} name={nameOf(p.id)} life={lifeOf(p.id)}
            role={i === 0 ? 'selected person' : i === placed.length - 1 ? 'compared person' : null}
            end={i === 0 || i === placed.length - 1} onOpen={() => onSelect(p.id)}
          />
        ))}
      </svg>
    </div>
  );
}
