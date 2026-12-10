// Screen-distance grouping for nearby place markers. No geography is inferred: this only decides
// which markers would overlap at the current zoom, and the caller labels the group as a grouping.
export interface ScreenPoint { id: string; x: number; y: number; weight: number }

/** Greedy grouping: heaviest points seed groups, others join the first seed within `radius` px. Radius 0 groups nothing. */
export function groupByDistance(points: ScreenPoint[], radius: number): ScreenPoint[][] {
  const sorted = [...points].sort((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1));
  const groups: ScreenPoint[][] = [];
  for (const p of sorted) {
    const home = radius > 0 ? groups.find(([seed]) => Math.hypot(seed.x - p.x, seed.y - p.y) <= radius) : undefined;
    if (home) home.push(p); else groups.push([p]);
  }
  return groups;
}

/** Largest pixel distance between any two members. */
export function spread(group: ScreenPoint[]): number {
  let d = 0;
  for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) d = Math.max(d, Math.hypot(group[i].x - group[j].x, group[i].y - group[j].y));
  return d;
}
