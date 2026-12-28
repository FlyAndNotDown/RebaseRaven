// A soft tail and a bright leading edge share the exact track, including bends.
export function Trace({ path, delay = 0 }: { path: string; delay?: number }) {
  return <g className="art-trace" strokeLinecap="round">
    {[16, 9, 4, 0.6].map((length, index) =>
      <path key={length} pathLength="100" d={path} strokeWidth={index === 3 ? 5 : 3}
        strokeDasharray={`${length} 120`} opacity={.2 + index * .2}
        style={{ animationDelay: `${delay}s` }} />)}
  </g>;
}
