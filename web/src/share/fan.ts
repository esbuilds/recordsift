// Coverage fan: how far back each ancestral line goes and how well each ancestor is sourced.
// Slot positions come from the Ancestors fan layout (graph/model.ts). `fanModel` reduces the data to what may
// be shown under the output mask; `fanArtifact` only ever sees that reduced model, so a hidden person's name,
// dates and counts cannot reach the drawing.
import { FAN, polar, slotAngles, type FanSlot } from '../graph/model.ts';
import { PROTECTION_NOTE, type Mask } from '../mask.ts';
import { TIER_LABEL, tierOf, type PersonFacts, type Tier } from './facts.ts';
import { CARD, fitText, footer, header, inkOn, mix, plural, textWidth, wrapText, type Artifact, type Fill, type Palette, type Shape } from './scene.ts';

export interface FanCell {
  key: string;
  ring: number;
  index: number;
  /** 'living' = a possibly-living person the mask hides: drawn blank, nothing else kept */
  state: 'filled' | 'living' | 'empty';
  facts: number;
  cited: number;
  /** only set when names were asked for and the mask allows this person to be named */
  name: string | null;
}
export interface FanModel {
  depth: number;
  cells: FanCell[];
  /** ancestor slots, not counting the starting person */
  slots: number;
  recorded: number;
  living: number;
  facts: number;
  cited: number;
  byRing: { ring: number; slots: number; recorded: number }[];
  names: boolean;
}

export function fanModel(slots: FanSlot[], facts: Map<string, PersonFacts>, m: Mask, opts: { names: boolean }): FanModel {
  // Tags from "Mask everyone" are not names worth printing, so the option only applies below that level.
  const names = opts.names && !m.on;
  const cells: FanCell[] = slots.map((s) => {
    const base = { key: s.key, ring: s.ring, index: s.index, facts: 0, cited: 0, name: null };
    if (!s.node) return { ...base, state: 'empty' };
    if (m.hidden(s.node)) return { ...base, state: 'living' };
    const f = facts.get(s.node.id);
    return { ...base, state: 'filled', facts: f?.facts ?? 0, cited: f?.cited ?? 0, name: names ? m.name(s.node) : null };
  });
  const depth = Math.max(0, ...cells.map((c) => c.ring));
  const anc = cells.filter((c) => c.ring > 0);
  // Totals count each shown person once, however many slots a repeated ancestor fills.
  const seen = new Set<string>();
  let total = 0, cited = 0;
  slots.forEach((s, i) => {
    if (cells[i].state !== 'filled' || seen.has(s.node!.id)) return;
    seen.add(s.node!.id);
    total += cells[i].facts; cited += cells[i].cited;
  });
  return {
    depth, cells, names,
    slots: anc.length,
    recorded: anc.filter((c) => c.state !== 'empty').length,
    living: new Set(slots.filter((_, i) => cells[i].state === 'living').map((s) => s.node!.id)).size,
    facts: total, cited,
    byRing: Array.from({ length: depth }, (_, i) => {
      const ring = anc.filter((c) => c.ring === i + 1);
      return { ring: i + 1, slots: ring.length, recorded: ring.filter((c) => c.state !== 'empty').length };
    }),
  };
}

const f = (v: number) => v.toFixed(2);
const H = 760, R0 = 40, R = 380, CX = CARD.pad + R + 6, CY = 134 + R, GAP = 1;

function sector(r0: number, r1: number, a0: number, a1: number): string {
  const ri = r0 + GAP, ro = r1 - GAP;
  const pt = (r: number, a: number) => { const [x, y] = polar(r, a); return `${f(CX + x)},${f(CY + y)}`; };
  const big = a1 - a0 > Math.PI ? 1 : 0;
  return `M${pt(ro, a0 + GAP / ro)} A${ro},${ro} 0 ${big} 1 ${pt(ro, a1 - GAP / ro)} L${pt(ri, a1 - GAP / ri)} A${ri},${ri} 0 ${big} 0 ${pt(ri, a0 + GAP / ri)} Z`;
}

/** Text centred on a point of the fan (radius, angle), turned by `deg`. The baseline is shifted so the glyphs sit on the point. */
function at(r: number, a: number, deg: number, text: string, size: number, fill: string, o: { mono?: boolean; weight?: number } = {}): Shape {
  const [x, y] = polar(r, a), t = (deg * Math.PI) / 180, down = size * 0.35;
  return { t: 'text', x: CX + x - Math.sin(t) * down, y: CY + y + Math.cos(t) * down, text, size, fill, anchor: 'middle', rotate: deg, ...o };
}

export function fanArtifact(model: FanModel, p: Palette, m: Mask): Artifact {
  const ringW = (R - R0) / Math.max(1, model.depth);
  const ramp: Record<Tier, string> = { 0: p.sunken, 1: mix(p.bg, p.series, 0.3), 2: mix(p.bg, p.series, 0.62), 3: p.series };
  const hatch: Fill = { hatch: p.lineStrong, bg: p.bg };
  const shapes: Shape[] = [];

  for (const c of model.cells) {
    const tier = tierOf(c.facts, c.cited);
    const fill: Fill = c.state === 'empty' ? hatch : c.state === 'living' ? p.bg : ramp[tier];
    const ink = c.state === 'filled' ? (tier === 0 ? p.text2 : inkOn(ramp[tier])) : p.muted;
    const count = c.state === 'filled' ? `${c.cited}/${c.facts}` : '';
    if (c.ring === 0) {
      shapes.push({ t: 'circle', cx: CX, cy: CY, r: R0 - GAP, fill, stroke: p.lineStrong });
      shapes.push({ t: 'text', x: CX, y: CY + (count ? -2 : 4), text: 'Start', size: 12, weight: 600, fill: ink, anchor: 'middle' });
      if (count) shapes.push({ t: 'text', x: CX, y: CY + 13, text: count, size: 11, mono: true, fill: ink, anchor: 'middle' });
      continue;
    }
    const r0 = R0 + (c.ring - 1) * ringW, r1 = r0 + ringW, rm = (r0 + r1) / 2;
    const [a0, a1] = slotAngles(c.ring, c.index), am = (a0 + a1) / 2, deg = (am * 180) / Math.PI;
    shapes.push({ t: 'path', d: sector(r0, r1, a0, a1), fill, stroke: c.state === 'empty' ? p.line : p.lineStrong, ...(c.state === 'living' ? { dash: '3 3' } : {}) });
    if (c.state !== 'filled') continue;
    const arc = rm * (a1 - a0) - 8, thick = ringW - 8;
    // Along the arc while there is room, turned so it is never upside down.
    const along = Math.abs(deg) > 90 ? deg - Math.sign(deg) * 180 : deg;
    const across = deg >= 0 ? deg - 90 : deg + 90;
    const countW = textWidth(count, 11, { mono: true });
    // A name is shown whole or as its last word, never cut short: the alt text and the app carry the rest.
    const whole = (max: number, size: number, min: number) => {
      const tries = c.name ? [c.name, c.name.split(/\s+/).pop()!] : [];
      for (const t of tries) { const r = fitText(t, max, size, { weight: 600, min }); if (r && r.text === t) return r; }
      return null;
    };
    const name = thick >= 30 && arc >= 56 ? whole(arc, 12.5, 10) : null;
    const radial = !name && arc >= 12 && thick >= 44 ? whole(thick, 11.5, 9.5) : null;
    if (name) {
      const flip = along !== deg ? -1 : 1;
      shapes.push(at(rm + 7 * flip, am, along, name.text, name.size, ink, { weight: 600 }));
      shapes.push(at(rm - 8 * flip, am, along, count, 11, ink, { mono: true }));
    } else if (radial) {
      shapes.push(at(rm, am, across, radial.text, radial.size, ink, { weight: 600 }));
    } else if (arc >= countW && thick >= 13) shapes.push(at(rm, am, along, count, 11, ink, { mono: true }));
    else if (thick >= countW && arc >= 11) shapes.push(at(rm, am, across, count, 11, ink, { mono: true }));
  }
  // Generation numbers along the right-hand edge of the fan.
  for (let ring = 1; ring <= model.depth; ring++) shapes.push(at(R0 + (ring - 0.5) * ringW, FAN.sweep + 0.055, 0, String(ring), 11.5, p.muted, { mono: true }));

  // Legend
  const lx = 900, lw = CARD.w - CARD.pad - lx;
  let y = 176;
  const heading = (text: string) => { shapes.push({ t: 'text', x: lx, y, text, size: 14, weight: 600, fill: p.text }); y += 14; };
  const row = (fill: Fill, label: string, dash?: string) => {
    shapes.push({ t: 'rect', x: lx, y, w: 20, h: 20, r: 3, fill, stroke: p.lineStrong, ...(dash ? { dash } : {}) });
    shapes.push({ t: 'text', x: lx + 30, y: y + 15, text: label, size: 14, fill: p.text2 });
    y += 30;
  };
  heading('Facts with a citation');
  for (const t of [3, 2, 1, 0] as Tier[]) row(ramp[t], TIER_LABEL[t]);
  y += 8;
  row(hatch, 'Not recorded');
  if (model.living > 0 || m.mode === 'living') row(p.bg, 'Living, left blank', '3 3');
  y += 22;
  const stat = (value: string, label: string) => {
    shapes.push({ t: 'text', x: lx, y, text: value, size: 22, weight: 600, mono: true, fill: p.text });
    shapes.push({ t: 'text', x: lx, y: y + 20, text: label, size: 13.5, fill: p.muted });
    y += 54;
  };
  stat(`${model.recorded} of ${model.slots}`, 'ancestor slots recorded');
  stat(`${model.cited} of ${model.facts}`, 'facts shown have a citation');
  for (const line of wrapText('Numbers in a slot are cited facts out of recorded facts. Rings count generations back from the centre. A citation does not show that a fact is accurate.', lw, 12.5, 6)) {
    shapes.push({ t: 'text', x: lx, y, text: line, size: 12.5, fill: p.muted });
    y += 17;
  }

  const subtitle = `${plural(model.depth, 'generation')} back from the starting person, ${model.recorded} of ${model.slots} ancestor slots recorded`;
  shapes.unshift(...header(p, 'Ancestor coverage', subtitle));
  shapes.push(...footer(p, H, PROTECTION_NOTE[m.mode]));

  const alt = [
    `Fan chart of ancestor coverage over ${plural(model.depth, 'generation')}.`,
    `${model.recorded} of ${model.slots} ancestor slots are recorded.`,
    model.byRing.map((g) => `Generation ${g.ring}: ${g.recorded} of ${g.slots}.`).join(' '),
    `${model.cited} of ${model.facts} facts about the people shown have a citation.`,
    model.living > 0 ? `${plural(model.living, 'possibly living person', 'possibly living people')} left blank.` : '',
    model.names ? 'Names of people who are not hidden are shown.' : 'No names are shown.',
  ].filter(Boolean).join(' ');
  return { scene: { w: CARD.w, h: H, bg: p.bg, shapes }, alt, fileBase: 'recordsift-ancestor-coverage', protection: m.mode, hiddenPeople: model.living };
}
