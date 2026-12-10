// Data for the share artifacts, read from the existing local API. Nothing is sent anywhere else.
// Integration point: facts and citations per person come from one /api/person request each. A checkup endpoint
// that returns { id, facts, cited, deathRecorded } for a root and depth would replace `details` in one request.
import { api, qs, type Coverage, type GraphData, type PersonDetail, type Relationship, type Research } from '../api.ts';
import { buildIndex, fanSlots, type FanSlot } from '../graph/model.ts';
import { personFacts, type PersonFacts } from './facts.ts';
import { DATE_RULES } from './scorecard.ts';

async function details(ids: string[]): Promise<Map<string, PersonDetail>> {
  const out = new Map<string, PersonDetail>();
  const queue = [...new Set(ids)];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) out.set(id, await api<PersonDetail>(`/api/person/${encodeURIComponent(id)}`));
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

export interface Ancestry {
  datasetId: string;
  depth: number;
  slots: FanSlot[];
  /** the starting person and every ancestor within `depth` */
  facts: Map<string, PersonFacts>;
  coverage: Coverage;
  research: Research;
  /** true when the tree is too wide for one request and some ancestors were left out */
  truncated: boolean;
}

export async function loadAncestry(focusId: string, depth: number): Promise<Ancestry> {
  const [graph, coverage] = await Promise.all([
    api<GraphData>(`/api/graph?${qs({ focus: focusId, up: depth, down: 0 })}`),
    api<Coverage>(`/api/coverage?${qs({ root: focusId, depth })}`),
  ]);
  // /api/graph also returns the starting person's partners; they are not ancestors.
  const nodes = graph.nodes.filter((n) => n.focus || n.generation < 0);
  const people = await details(nodes.map((n) => n.id));
  const datasetId = people.get(focusId)!.provenance.datasetId;
  const research = await api<Research>(`/api/research?${qs({ dataset: datasetId, root: focusId, depth, rules: [...DATE_RULES], limit: 500 })}`);
  const trimmed = { ...graph, nodes };
  return {
    datasetId, depth,
    slots: fanSlots(trimmed, buildIndex(graph.unions), depth),
    facts: new Map([...people].map(([id, d]) => [id, personFacts(d)])),
    coverage, research,
    truncated: graph.truncated,
  };
}

export interface Related { rel: Relationship; facts: PersonFacts[] }

/** The relationship and the full record of everyone on it, so the living rule sees undated deaths and burials. */
export async function loadRelated(aId: string, bId: string): Promise<Related> {
  const rel = await api<Relationship>(`/api/relationship?${qs({ a: aId, b: bId })}`);
  const first = rel.relationships[0];
  const ids = [aId, bId, ...(first ? [...first.path.map((s) => s.to), ...first.commonAncestors.map((c) => c.id)] : [])];
  const people = await details(ids);
  return { rel, facts: [...people.values()].map(personFacts) };
}
