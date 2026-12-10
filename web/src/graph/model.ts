// Pure helpers for the family graph: relationship index, lineage paths, layout geometry and
// keyboard neighbours. Everything is derived from the /api/graph payload; nothing is invented.
import { Graph, layout } from '@dagrejs/dagre';
import type { GraphData } from '../api.ts';

export type GNode = GraphData['nodes'][number];
export type GUnion = GraphData['unions'][number];
export type LayoutKind = 'hourglass' | 'fan' | 'descendants';
export type Dir = 'up' | 'down' | 'left' | 'right';

export const NODE_W = 188, NODE_H = 58;

export interface Index {
  /** unions in which the person is listed as a child */
  childOf: Map<string, GUnion[]>;
  /** unions in which the person is listed as a partner */
  partnerOf: Map<string, GUnion[]>;
}

export function buildIndex(unions: GUnion[]): Index {
  const childOf = new Map<string, GUnion[]>(), partnerOf = new Map<string, GUnion[]>();
  const push = (map: Map<string, GUnion[]>, k: string, u: GUnion) => { const a = map.get(k); if (a) a.push(u); else map.set(k, [u]); };
  for (const u of unions) {
    u.partners.forEach((p) => push(partnerOf, p, u));
    u.children.forEach((c) => push(childOf, c.id, u));
  }
  return { childOf, partnerOf };
}

const walk = (start: string, next: (id: string) => string[]) => {
  const seen = new Set([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) for (const n of next(queue[i])) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  return seen;
};
const parentsOf = (ix: Index, id: string) => (ix.childOf.get(id) ?? []).flatMap((u) => u.partners);
const childrenOf = (ix: Index, id: string) => (ix.partnerOf.get(id) ?? []).flatMap((u) => u.children.map((c) => c.id));

/** The selected person, their descendants and the partners of each: the Descendants layout. */
export function descendantSubset(data: GraphData): { nodes: GNode[]; unions: GUnion[] } {
  const ix = buildIndex(data.unions);
  const line = walk(data.focusId, (id) => childrenOf(ix, id));
  const unions = data.unions.filter((u) => u.partners.some((p) => line.has(p)));
  const keep = new Set(line);
  for (const u of unions) u.partners.forEach((p) => keep.add(p));
  return { nodes: data.nodes.filter((n) => keep.has(n.id)), unions };
}

// ---------- lineage highlighting

export interface Lineage { people: Set<string>; unions: Set<string>; /** `${personId}|${unionId}` */ links: Set<string> }
export const linkKey = (personId: string, unionId: string) => `${personId}|${unionId}`;

/**
 * The line(s) connecting `target` to `focus`.
 * Direct ancestor or descendant: every recorded line of descent between the two, so a repeated
 * ancestor lights up all of its lines. Anyone else: every shortest chain of family records, plus
 * the shared parents where the chain turns from one sibling to another.
 */
export function lineage(unions: GUnion[], ix: Index, focus: string, target: string): Lineage | null {
  if (focus === target) return null;
  const out: Lineage = { people: new Set([focus, target]), unions: new Set(), links: new Set() };

  const direct = (top: string, bottom: string) => {
    const below = walk(top, (id) => childrenOf(ix, id));
    if (!below.has(bottom)) return false;
    const above = walk(bottom, (id) => parentsOf(ix, id));
    const on = (id: string) => below.has(id) && above.has(id);
    for (const u of unions) {
      const ps = u.partners.filter(on), cs = u.children.filter((c) => on(c.id));
      if (!ps.length || !cs.length) continue;
      out.unions.add(u.id);
      for (const p of ps) { out.people.add(p); out.links.add(linkKey(p, u.id)); }
      for (const c of cs) { out.people.add(c.id); out.links.add(linkKey(c.id, u.id)); }
    }
    return true;
  };
  if (direct(target, focus) || direct(focus, target)) return out;

  // Collateral relatives: breadth-first over people and family records, keeping every shortest chain.
  const P = (id: string) => `p:${id}`, U = (id: string) => `u:${id}`;
  const byId = new Map(unions.map((u) => [u.id, u]));
  const neighbours = (k: string) => {
    const id = k.slice(2);
    if (k[0] === 'p') return [...(ix.childOf.get(id) ?? []), ...(ix.partnerOf.get(id) ?? [])].map((u) => U(u.id));
    const u = byId.get(id)!;
    return [...u.partners, ...u.children.map((c) => c.id)].map(P);
  };
  const dist = new Map<string, number>([[P(focus), 0]]);
  const queue = [P(focus)];
  for (let i = 0; i < queue.length && !dist.has(P(target)); i++) {
    for (const n of neighbours(queue[i])) if (!dist.has(n)) { dist.set(n, dist.get(queue[i])! + 1); queue.push(n); }
  }
  if (!dist.has(P(target))) return out;
  const back = [P(target)];
  const seen = new Set(back);
  for (let i = 0; i < back.length; i++) {
    const k = back[i], d = dist.get(k)!;
    if (k[0] === 'p') out.people.add(k.slice(2)); else out.unions.add(k.slice(2));
    for (const n of neighbours(k)) {
      if (dist.get(n) !== d - 1) continue;
      out.links.add(k[0] === 'p' ? linkKey(k.slice(2), n.slice(2)) : linkKey(n.slice(2), k.slice(2)));
      if (!seen.has(n)) { seen.add(n); back.push(n); }
    }
  }
  // Where a chain enters and leaves a family record through two children, the link is through
  // that record's parents, so show them.
  for (const uid of out.unions) {
    const u = byId.get(uid)!;
    const viaChildren = u.children.filter((c) => out.links.has(linkKey(c.id, uid))).length;
    const viaPartners = u.partners.filter((p) => out.links.has(linkKey(p, uid))).length;
    if (viaChildren >= 2 && viaPartners === 0) for (const p of u.partners) { out.people.add(p); out.links.add(linkKey(p, uid)); }
  }
  return out;
}

// ---------- layered layout (hourglass and descendants)

export interface Bounds { x: number; y: number; width: number; height: number }
export interface Layered { pos: Map<string, { x: number; y: number }>; bounds: Bounds }

export function layeredLayout(nodes: GNode[], unions: GUnion[]): Layered {
  const g = new Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 26, ranksep: 34, marginx: 30, marginy: 30 });
  g.setDefaultEdgeLabel(() => ({}));
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H });
  for (const u of unions) {
    g.setNode(u.id, { width: 14, height: 14 });
    u.partners.forEach((p) => ids.has(p) && g.setEdge(p, u.id, { weight: 3, minlen: 1 }));
    u.children.forEach((c) => ids.has(c.id) && g.setEdge(u.id, c.id, { weight: 1, minlen: 1 }));
  }
  layout(g);
  const pos = new Map<string, { x: number; y: number }>();
  for (const id of g.nodes()) { const p = g.node(id) as { x: number; y: number }; pos.set(id, { x: p.x, y: p.y }); }
  const info = g.graph() as { width?: number; height?: number };
  return { pos, bounds: { x: 0, y: 0, width: info.width ?? 800, height: info.height ?? 600 } };
}

/** Arrow-key neighbour in a layered layout. Up: a parent. Down: a child. Left/right: the next card in the same row. */
export function layeredNeighbour(lay: Layered, nodes: GNode[], ix: Index, id: string, dir: Dir): string | null {
  const here = lay.pos.get(id);
  if (!here) return null;
  const nearest = (ids: string[]) => {
    let best: string | null = null, bestD = Infinity;
    for (const c of ids) { const p = lay.pos.get(c); if (!p || c === id) continue; const d = Math.abs(p.x - here.x); if (d < bestD) { bestD = d; best = c; } }
    return best;
  };
  if (dir === 'up') return nearest(parentsOf(ix, id));
  if (dir === 'down') return nearest(childrenOf(ix, id));
  const sign = dir === 'left' ? -1 : 1;
  return nearest(nodes.map((n) => n.id).filter((c) => { const p = lay.pos.get(c); return !!p && Math.abs(p.y - here.y) < 1 && (p.x - here.x) * sign > 0; }));
}

const ANCESTOR_ROWS = ['Parents', 'Grandparents', 'Great-grandparents'];
const DESCENDANT_ROWS = ['Children', 'Grandchildren', 'Great-grandchildren'];
const nth = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
/** Row name for a generation number relative to the selected person. */
export function generationLabel(g: number): string {
  if (g === 0) return 'Selected generation';
  const rows = g < 0 ? ANCESTOR_ROWS : DESCENDANT_ROWS, d = Math.abs(g);
  return d <= 3 ? rows[d - 1] : `${nth(d - 2)} ${rows[2].toLowerCase()}`;
}

/** One marker per generation, at the row most of that generation sits on. */
export function generationRows(lay: Layered, nodes: GNode[]): { generation: number; y: number; label: string }[] {
  const tally = new Map<number, Map<number, number>>();
  for (const n of nodes) {
    const p = lay.pos.get(n.id);
    if (!p) continue;
    const rows = tally.get(n.generation) ?? new Map<number, number>();
    rows.set(p.y, (rows.get(p.y) ?? 0) + 1);
    tally.set(n.generation, rows);
  }
  const out: { generation: number; y: number; label: string }[] = [];
  for (const [generation, rows] of [...tally].sort((a, b) => a[0] - b[0])) {
    const y = [...rows].sort((a, b) => b[1] - a[1])[0][0];
    if (out.some((r) => Math.abs(r.y - y) < NODE_H / 2)) continue; // generations that share a row (uneven lines) get one marker
    out.push({ generation, y, label: generationLabel(generation) });
  }
  return out;
}

// ---------- ancestors fan

export interface FanSlot {
  /** 'f' for the selected person, then one digit per step up: 'f0' and 'f1' are the two parent slots */
  key: string;
  ring: number;
  index: number;
  node: GNode | null;
  /** how the child in the slot below is linked to this family: 'birth', 'adopted', 'mixed: ...', ... */
  pedigree: string | null;
  /** number of slots in the whole fan filled by this same person */
  copies: number;
  /** other parent families of this person that the fan does not draw */
  otherFamilies: number;
  /** why the slot is empty; null when someone is recorded */
  empty: null | 'not recorded' | 'not loaded' | 'no child';
}

const FAMILY_ORDER = ['birth', 'unspecified', 'mixed', 'adopted', 'foster', 'step', 'other', 'sealing'];
const familyRank = (pedigree: string) => { const i = FAMILY_ORDER.indexOf(pedigree.startsWith('mixed') ? 'mixed' : pedigree); return i < 0 ? FAMILY_ORDER.length : i; };

/**
 * Ancestor slots, ring by ring. Each person gets two parent slots filled from ONE family record:
 * the birth family when there is one, otherwise the first other recorded family (adoptive, foster,
 * step). Partner order is the order in the family record; nothing is guessed from names.
 */
export function fanSlots(data: GraphData, ix: Index, depth: number): FanSlot[] {
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const focus = byId.get(data.focusId);
  if (!focus) return [];
  const slots: FanSlot[] = [{ key: 'f', ring: 0, index: 0, node: focus, pedigree: null, copies: 1, otherFamilies: 0, empty: null }];
  let prev = slots;
  for (let ring = 1; ring <= depth; ring++) {
    const next: FanSlot[] = [];
    for (const child of prev) {
      const fams = child.node ? (ix.childOf.get(child.node.id) ?? []).filter((u) => u.partners.length > 0) : [];
      const ped = (u: GUnion) => u.children.find((c) => c.id === child.node!.id)!.pedigree;
      const fam = fams.slice().sort((a, b) => familyRank(ped(a)) - familyRank(ped(b)))[0];
      if (child.node) child.otherFamilies = Math.max(0, fams.length - 1);
      for (let i = 0; i < 2; i++) {
        const node = fam ? byId.get(fam.partners[i]) ?? null : null;
        const empty = node ? null : !child.node ? 'no child' : child.node.hiddenParents > 0 ? 'not loaded' : 'not recorded';
        next.push({ key: child.key + i, ring, index: child.index * 2 + i, node, pedigree: node && fam ? ped(fam) : null, copies: 1, otherFamilies: 0, empty });
      }
    }
    slots.push(...next);
    prev = next;
  }
  const count = new Map<string, number>();
  for (const s of slots) if (s.node) count.set(s.node.id, (count.get(s.node.id) ?? 0) + 1);
  for (const s of slots) if (s.node) s.copies = count.get(s.node.id)!;
  return slots;
}

export const FAN = { r0: 58, arcRing: 70, radialRing: 124, arcRings: 2, sweep: (105 * Math.PI) / 180 };
/** Inner and outer radius of a ring. Rings 1 and 2 carry text along the arc; outer rings carry radial text and are wider. */
export function ringRadii(ring: number): [number, number] {
  if (ring === 0) return [0, FAN.r0];
  const arc = Math.min(ring, FAN.arcRings), rad = Math.max(0, ring - FAN.arcRings);
  const outer = FAN.r0 + arc * FAN.arcRing + rad * FAN.radialRing;
  return [outer - (ring <= FAN.arcRings ? FAN.arcRing : FAN.radialRing), outer];
}
/** Start and end angle of a slot, in radians clockwise from straight up. */
export function slotAngles(ring: number, index: number): [number, number] {
  const step = (2 * FAN.sweep) / 2 ** ring;
  return [-FAN.sweep + index * step, -FAN.sweep + (index + 1) * step];
}
export const polar = (r: number, a: number): [number, number] => [r * Math.sin(a), -r * Math.cos(a)];
export function fanBounds(depth: number): Bounds {
  const R = ringRadii(depth)[1] + 12;
  const bottom = Math.max(FAN.r0, -R * Math.cos(FAN.sweep)) + 12;
  return { x: -R, y: -R, width: 2 * R, height: R + bottom };
}

/** Arrow-key neighbour in the fan. Up: a parent slot (outward). Down: the child (inward). Left/right: next recorded slot in the ring. */
export function fanNeighbour(slots: FanSlot[], key: string, dir: Dir): string | null {
  const filled = new Map(slots.filter((s) => s.node).map((s) => [s.key, s]));
  const here = filled.get(key);
  if (!here) return null;
  if (dir === 'up') return filled.has(key + '0') ? key + '0' : filled.has(key + '1') ? key + '1' : null;
  if (dir === 'down') return key.length > 1 ? key.slice(0, -1) : null;
  const ring = [...filled.values()].filter((s) => s.ring === here.ring).sort((a, b) => a.index - b.index);
  const i = ring.findIndex((s) => s.key === key) + (dir === 'left' ? -1 : 1);
  return ring[i]?.key ?? null;
}

/** Slots on the line(s) from the hovered person down to the centre. A repeated ancestor lights every copy. */
export function fanLineage(slots: FanSlot[], key: string): Set<string> | null {
  const id = slots.find((s) => s.key === key)?.node?.id;
  if (!id || key === 'f') return null;
  const on = new Set<string>();
  for (const s of slots) if (s.node?.id === id) for (let i = 1; i <= s.key.length; i++) on.add(s.key.slice(0, i));
  return on;
}
