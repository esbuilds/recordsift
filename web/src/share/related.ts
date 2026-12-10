// "How we're related" card from /api/relationship. People the mask hides are shown by role only
// ("You", "Your parent", "Your second cousin"); everyone else by name and years. `relatedModel` does the
// masking; `relatedArtifact` draws the masked model and never sees a PersonRef.
import type { PersonRef, Relationship } from '../api.ts';
import { PROTECTION_NOTE, type Mask } from '../mask.ts';
import { CARD, fitText, footer, header, plural, wrapText, type Artifact, type Palette, type Shape } from './scene.ts';

export interface RelNode {
  label: string;
  /** years for a named person; empty for a person shown by role */
  detail: string;
  /** true when the person is shown by role because they may be living */
  role: boolean;
}
export interface RelatedModel {
  found: boolean;
  headline: string;
  summary: string;
  /** shared ancestors (or the one of the two people who is the other's ancestor) */
  top: RelNode[];
  /** line from just under the shared ancestors down to the first person */
  left: RelNode[];
  /** the same for the second person */
  right: RelNode[];
  qualifier: string;
  /** further connections the file records that the card does not draw */
  more: number;
  hidden: number;
}

/** Same wording as the server's kinship terms for a direct ancestor, n generations up. */
export const ancestorTerm = (n: number) => (n <= 1 ? 'parent' : n === 2 ? 'grandparent' : n === 3 ? 'great-grandparent' : `${n - 2}x great-grandparent`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const possessive = (label: string) => (label === 'You' ? 'Your' : `${label}'s`);

export function relatedModel(rel: Relationship, m: Mask): RelatedModel {
  const r = rel.relationships[0];
  if (!r) {
    return {
      found: false, headline: 'No shared ancestor is recorded', summary: 'These two people have no common ancestor in this file.',
      top: [], left: [], right: [], more: 0, hidden: 0,
      qualifier: 'A connection through a partner may still be recorded. This card only shows shared ancestors.',
    };
  }
  const people = new Map<string, PersonRef>(Object.entries(rel.people as Record<string, PersonRef>));
  for (const p of [rel.a, rel.b, ...r.commonAncestors]) people.set(p.id, p);
  let hidden = 0;
  const years = (p: PersonRef) => {
    const pm = m.of(p);
    if (pm.blank) return '';
    const b = p.birth && p.birth.kind !== 'unknown' ? `b. ${pm.short(p.birth)}` : 'b. not recorded';
    return `${b}, ${p.death && p.death.kind !== 'unknown' ? `d. ${pm.short(p.death)}` : 'd. not recorded'}`;
  };
  /** A hidden person becomes their role; nothing else about them is kept. */
  const node = (id: string, role: string): RelNode => {
    const p = people.get(id);
    if (!p || m.hidden(p)) { hidden++; return { label: role, detail: '', role: true }; }
    return { label: m.name(p), detail: years(p), role: false };
  };

  const dA = r.generationsFromA, dB = r.generationsFromB;
  const ids = [rel.a.id, ...r.path.map((s) => s.to)];
  const aHidden = m.hidden(rel.a);
  const a = node(rel.a.id, 'You');
  const b = node(rel.b.id, aHidden ? `Your ${r.termOnly}` : `Living ${r.termOnly}`);
  const above = (of: RelNode, n: number) => `${possessive(of.label)} ${ancestorTerm(n)}`;

  const left = ids.slice(0, dA).map((id, k) => (k === 0 ? a : node(id, above(a, k)))).reverse();
  const rightIds = ids.slice(dA + 1);
  const right = rightIds.map((id, i) => { const up = rightIds.length - 1 - i; return up === 0 ? b : node(id, above(b, up)); });
  let top: RelNode[];
  if (dA === 0) top = [a];
  else if (dB === 0) top = [b];
  else top = r.commonAncestors.slice(0, 2).map((c) => node(c.id, above(a, dA)));
  // Two shared ancestors hidden under the same role read better as one plural.
  if (top.length === 2 && top[0].role && top[1].role && top[0].label === top[1].label) top = [{ ...top[0], label: `${top[0].label}s` }];

  const lower = (n: RelNode) => (n.role ? n.label.charAt(0).toLowerCase() + n.label.slice(1) : n.label);
  const through = dA === 0 || dB === 0 ? 'direct line' : r.commonAncestors.length === 1 ? 'through one shared ancestor' : `through ${r.commonAncestors.length} shared ancestors`;
  return {
    found: true,
    headline: `${a.label} and ${lower(b)}`,
    summary: `${cap(r.termOnly)}, ${through}`,
    top, left: dA === 0 ? [] : left, right: dB === 0 ? [] : right,
    qualifier: r.qualifier,
    more: rel.relationships.length - 1,
    hidden,
  };
}

const TOP_Y = 150, TOP_H = 58, ROWS_Y = 236, PITCH = 64;
const MAX_ROWS = 6;

/** Long lines keep both ends and say how many generations are left out. */
function collapse(nodes: RelNode[]): (RelNode | number)[] {
  if (nodes.length <= MAX_ROWS) return nodes;
  const skipped = nodes.length - (MAX_ROWS - 1);
  return [...nodes.slice(0, 2), skipped, ...nodes.slice(nodes.length - (MAX_ROWS - 3))];
}

export function relatedArtifact(model: RelatedModel, p: Palette, m: Mask): Artifact {
  const shapes: Shape[] = [...header(p, model.headline, model.summary, "How we're related")];
  // The card is as tall as the longer of the two lines needs.
  const rows = Math.max(1, collapse(model.left).length, collapse(model.right).length);
  const notesY = model.found ? ROWS_Y + rows * PITCH + 22 : 270;
  const H = notesY + 18 + 26 + 62;
  const box = (n: RelNode, cx: number, y: number, w: number, h: number, strong: boolean) => {
    shapes.push({ t: 'rect', x: cx - w / 2, y, w, h, r: 6, fill: strong ? p.sunken : p.bg, stroke: strong ? p.text2 : p.lineStrong, sw: strong ? 1.5 : 1, ...(n.role ? { dash: '5 4' } : {}) });
    const name = fitText(n.label, w - 24, 16, { weight: 600, min: 11 });
    const two = !!n.detail && h >= 40;
    if (name) shapes.push({ t: 'text', x: cx, y: y + (two ? h / 2 - 3 : h / 2 + 5.5), text: name.text, size: name.size, weight: 600, fill: p.text, anchor: 'middle' });
    if (two) shapes.push({ t: 'text', x: cx, y: y + h / 2 + 15, text: n.detail, size: 12.5, mono: true, fill: p.muted, anchor: 'middle' });
  };

  if (!model.found) {
    shapes.push({ t: 'text', x: CARD.pad, y: 220, text: model.qualifier, size: 16, fill: p.text2 });
  } else {
    const mid = CARD.w / 2, lx = 330, rx = 870, joinY = TOP_Y + TOP_H + 14;
    const tw = model.top.length === 2 ? 300 : 380;
    model.top.forEach((n, i) => box(n, model.top.length === 2 ? mid + (i ? 1 : -1) * (tw / 2 + 10) : mid, TOP_Y, tw, TOP_H, true));
    if (model.top.length === 2) shapes.push({ t: 'line', x1: mid - 10, y1: TOP_Y + TOP_H / 2, x2: mid + 10, y2: TOP_Y + TOP_H / 2, stroke: p.text2, sw: 1.5 });
    const cols: [RelNode[], number][] = [[model.left, lx], [model.right, rx]];
    const used = cols.filter(([nodes]) => nodes.length);
    if (used.length) {
      shapes.push({ t: 'line', x1: mid, y1: TOP_Y + TOP_H, x2: mid, y2: joinY, stroke: p.lineStrong, sw: 1.5 });
      const xs = [mid, ...used.map(([, x]) => x)];
      shapes.push({ t: 'line', x1: Math.min(...xs), y1: joinY, x2: Math.max(...xs), y2: joinY, stroke: p.lineStrong, sw: 1.5 });
    }
    const pitch = PITCH, bh = pitch - 14;
    for (const [nodes, cx] of used) {
      const list = collapse(nodes);
      list.forEach((n, i) => {
        const y = ROWS_Y + i * pitch;
        shapes.push({ t: 'line', x1: cx, y1: i === 0 ? joinY : y - 14, x2: cx, y2: y, stroke: p.lineStrong, sw: 1.5 });
        if (typeof n === 'number') shapes.push({ t: 'text', x: cx, y: y + bh / 2 + 5, text: `${plural(n, 'more generation')} not drawn`, size: 14, fill: p.muted, anchor: 'middle' });
        else box(n, cx, y, 400, bh, i === list.length - 1);
      });
    }
    const notes = [
      model.hidden > 0 ? 'Dashed outline: a living person, shown by role and never named.' : '',
      model.more > 0 ? `${plural(model.more, 'more connection')} between these two people ${model.more === 1 ? 'is' : 'are'} recorded and not drawn.` : '',
      model.qualifier,
    ].filter(Boolean).join(' ');
    wrapText(notes, CARD.w - 2 * CARD.pad, 13, 2).forEach((line, i) => shapes.push({ t: 'text', x: CARD.pad, y: notesY + i * 18, text: line, size: 13, fill: p.muted }));
  }
  shapes.push(...footer(p, H, PROTECTION_NOTE[m.mode]));

  const list = (nodes: RelNode[]) => nodes.map((n) => (n.detail ? `${n.label} (${n.detail})` : n.label)).join(', then ');
  const alt = !model.found ? `${model.headline}. ${model.summary} ${model.qualifier}` : [
    `How two people are related: ${model.headline}. ${model.summary}.`,
    `At the top: ${model.top.map((n) => (n.detail ? `${n.label} (${n.detail})` : n.label)).join(' and ')}.`,
    model.left.length ? `First line down: ${list(model.left)}.` : '',
    model.right.length ? `Second line down: ${list(model.right)}.` : '',
    model.hidden > 0 ? `${plural(model.hidden, 'living person', 'living people')} shown by role, not by name.` : '',
    model.qualifier,
  ].filter(Boolean).join(' ');
  return { scene: { w: CARD.w, h: H, bg: p.bg, shapes }, alt, fileBase: 'recordsift-how-we-are-related', protection: m.mode, hiddenPeople: model.hidden };
}
