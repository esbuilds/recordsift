// Checkup scorecard: four figures for one person's ancestry. Counts only, so it never carries a name, date or place.
// Integration point: the figures are computed here from /api/person (facts and citations), /api/research (date
// checks) and /api/coverage (generations). When the checkup endpoints exist, `scoreModel` is the one function to
// replace with their summary.
import type { Coverage, Research } from '../api.ts';
import type { Protection } from '../mask.ts';
import type { PersonFacts } from './facts.ts';
import { CARD, footer, header, plural, type Artifact, type Palette, type Shape } from './scene.ts';

export interface ScoreModel {
  people: number;
  facts: number;
  cited: number;
  /** findings from the chronology and parent-child date checks */
  reviewDates: number;
  /** generations asked for */
  depth: number;
  /** deepest generation with at least one recorded ancestor */
  covered: number;
  generations: { generation: number; known: number; expected: number }[];
}

/** The research rules that are about dates: impossible order within a life, and parent-child ages. */
export const DATE_RULES = ['chronology', 'parent_child_dates'] as const;

export function scoreModel(people: PersonFacts[], coverage: Pick<Coverage, 'generations'>, research: Pick<Research, 'countsByRule'>, depth: number): ScoreModel {
  const generations = coverage.generations.filter((g) => g.generation <= depth).map((g) => ({ generation: g.generation, known: g.uniquePeople, expected: g.expectedPositions }));
  return {
    people: people.length,
    facts: people.reduce((n, p) => n + p.facts, 0),
    cited: people.reduce((n, p) => n + p.cited, 0),
    reviewDates: DATE_RULES.reduce((n, r) => n + (research.countsByRule[r] ?? 0), 0),
    depth,
    covered: Math.max(0, ...generations.filter((g) => g.known > 0).map((g) => g.generation)),
    generations,
  };
}

const H = 630;

export function scorecardArtifact(s: ScoreModel, p: Palette, protection: Protection): Artifact {
  const shapes: Shape[] = [...header(p, 'Tree checkup', `Starting person and ancestors, ${plural(s.depth, 'generation')} back, ${plural(s.people, 'person', 'people')}`)];
  const share = s.facts ? Math.round((s.cited / s.facts) * 100) : 0;
  const tiles: [string, string, string][] = [
    [String(s.facts), 'Facts recorded', 'names and events'],
    [s.facts ? `${share}%` : 'n/a', 'Facts with a citation', `${s.cited} of ${s.facts}`],
    [String(s.reviewDates), 'Dates to review', 'order and age checks'],
    [String(s.covered), 'Generations covered', `of ${s.depth} checked`],
  ];
  const inner = CARD.w - 2 * CARD.pad, tw = inner / tiles.length;
  tiles.forEach(([value, label, detail], i) => {
    const x = CARD.pad + i * tw;
    if (i > 0) shapes.push({ t: 'line', x1: x - 16, y1: 168, x2: x - 16, y2: 306, stroke: p.line });
    shapes.push({ t: 'text', x, y: 232, text: value, size: 64, weight: 600, mono: true, fill: p.text });
    shapes.push({ t: 'text', x, y: 270, text: label, size: 17, weight: 500, fill: p.text2 });
    shapes.push({ t: 'text', x, y: 294, text: detail, size: 14, mono: /\d/.test(detail), fill: p.muted });
  });

  shapes.push({ t: 'text', x: CARD.pad, y: 372, text: 'Ancestors recorded, by generation', size: 14, weight: 600, fill: p.text });
  const gens = s.generations.slice(0, 8);
  const gw = inner / Math.max(4, gens.length);
  gens.forEach((g, i) => {
    const x = CARD.pad + i * gw, w = gw - 24, part = Math.min(1, g.expected ? g.known / g.expected : 0);
    shapes.push({ t: 'text', x, y: 408, text: gw > 150 ? `Generation ${g.generation}` : `Gen. ${g.generation}`, size: 13.5, fill: p.text2 });
    shapes.push({ t: 'rect', x, y: 420, w, h: 12, r: 3, fill: p.sunken, stroke: p.line });
    if (part > 0) shapes.push({ t: 'rect', x, y: 420, w: Math.max(6, w * part), h: 12, r: 3, fill: p.series });
    shapes.push({ t: 'text', x, y: 456, text: `${g.known} of ${g.expected}`, size: 14, mono: true, fill: p.text });
  });
  if (!gens.length) shapes.push({ t: 'text', x: CARD.pad, y: 408, text: 'No parents are recorded for the starting person.', size: 14, fill: p.muted });
  shapes.push({ t: 'text', x: CARD.pad, y: 520, text: 'A fact is one recorded name or event. A citation does not show that a fact is accurate.', size: 13.5, fill: p.muted });
  shapes.push(...footer(p, H, 'Counts only: no names, dates or places'));

  const alt = [
    `Tree checkup for one person and ${plural(s.depth, 'generation')} of ancestors, ${plural(s.people, 'person', 'people')}.`,
    `${plural(s.facts, 'fact')} recorded, ${s.cited} with a citation${s.facts ? ` (${share}%)` : ''}.`,
    `${plural(s.reviewDates, 'date finding')} to review.`,
    `Ancestors are recorded in ${s.covered} of ${plural(s.depth, 'generation')}.`,
    gens.map((g) => `Generation ${g.generation}: ${g.known} of ${g.expected}.`).join(' '),
    'No names, dates or places are shown.',
  ].filter(Boolean).join(' ');
  return { scene: { w: CARD.w, h: H, bg: p.bg, shapes }, alt, fileBase: 'recordsift-checkup-scorecard', protection, hiddenPeople: 0 };
}
