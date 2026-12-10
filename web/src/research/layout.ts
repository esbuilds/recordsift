// Pure layout for ConnectionDiagram, kept free of React so it can be unit tested.

export interface Placed { id: string; col: number; level: number }

/** Column and generation level (0 = top row) of every person on a connecting path, in path order. */
export function placePath(steps: { from: string; to: string; relation: 'parent' | 'child' | 'partner' }[]): Placed[] {
  if (!steps.length) return [];
  const out: Placed[] = [{ id: steps[0].from, col: 0, level: 0 }];
  steps.forEach((s, i) => {
    const prev = out[out.length - 1];
    const before = steps[i - 1]?.relation;
    // A new column starts at every partner link and wherever the path turns from going up to going down or back.
    if (s.relation === 'partner') out.push({ id: s.to, col: prev.col + 1, level: prev.level });
    else if (s.relation === 'parent') out.push({ id: s.to, col: prev.col + (before === 'child' ? 1 : 0), level: prev.level - 1 });
    else out.push({ id: s.to, col: prev.col + (before === 'parent' ? 1 : 0), level: prev.level + 1 });
  });
  const top = Math.min(...out.map((p) => p.level));
  return out.map((p) => ({ ...p, level: p.level - top }));
}
