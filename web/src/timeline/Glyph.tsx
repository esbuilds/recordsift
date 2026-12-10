import type { EventGroup } from './groups.ts';

/** One distinct silhouette per event group, about 12px, centred on (cx, cy). Shape carries the type, not colour. */
export function Glyph({ group, cx = 0, cy = 0 }: { group: EventGroup; cx?: number; cy?: number }) {
  const t = `translate(${cx},${cy})`;
  switch (group) {
    case 'birth': return <circle transform={t} r={5.5} className="tl-glyph" />;
    case 'marriage': return <path transform={t} d="M0,-6.5 L6.5,0 L0,6.5 L-6.5,0 Z" className="tl-glyph" />;
    case 'death': return <rect transform={t} x={-5} y={-5} width={10} height={10} rx={1} className="tl-glyph" />;
    case 'migration': return <path transform={t} d="M-5,-6 L6.5,0 L-5,6 Z" className="tl-glyph" />;
    case 'residence': return <path transform={t} d="M0,-6.5 L6,-1.5 L6,5.5 L-6,5.5 L-6,-1.5 Z" className="tl-glyph" />;
    default: return <circle transform={t} r={4} className="tl-glyph ring" />;
  }
}
