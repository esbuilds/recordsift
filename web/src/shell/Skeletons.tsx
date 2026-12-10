// Placeholders shaped like the content they stand in for. CSS delays them by 200ms so fast responses never flash one.
const Bar = ({ w, h = 12 }: { w: string; h?: number }) => <span className="sk" style={{ width: w, height: h }} />;

export function ResultsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="skeleton sk-results" role="status" aria-label="Loading people">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="sk-result"><Bar w={`${46 + ((i * 17) % 30)}%`} h={14} /><Bar w="62%" /><Bar w={`${38 + ((i * 11) % 24)}%`} /></div>
      ))}
    </div>
  );
}

export function InspectorSkeleton() {
  return (
    <div className="skeleton sk-inspector" role="status" aria-label="Loading person">
      <Bar w="58%" h={24} />
      <Bar w="44%" />
      <Bar w="90%" /><Bar w="72%" />
      <div className="sk-row"><Bar w="70px" h={26} /><Bar w="86px" h={26} /><Bar w="62px" h={26} /><Bar w="88px" h={26} /></div>
      <Bar w="30%" h={14} />
      {Array.from({ length: 5 }, (_, i) => <div key={i} className="sk-event"><Bar w="60px" /><Bar w={`${50 + ((i * 13) % 30)}%`} /></div>)}
    </div>
  );
}
