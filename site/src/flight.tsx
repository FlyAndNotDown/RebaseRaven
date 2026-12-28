import { useId } from "react";
import { BrandMark } from "@/components/brand-mark";
import { useArtMotion } from "./use-art-motion";

export function Flight({ mark }: { mark: string }) {
  const dots = useId();
  const { ref, playing } = useArtMotion();
  return <div className="flight" aria-hidden="true" ref={ref} data-playing={playing}>
    <svg viewBox="0 0 800 480" fill="none" focusable="false">
      <defs>
        <pattern id={dots} width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".9" fill="currentColor" /></pattern>
      </defs>
      <g className="flight-chart">
        <path d="M-130 -42H970V554H-130Z" fill={`url(#${dots})`} opacity=".29" />
        <g stroke="currentColor" opacity=".18">
          <circle cx="440" cy="252" r="197" />
          <circle cx="440" cy="252" r="254" strokeDasharray="2 9" />
          <path d="M-20 390 835 126M87 20l600 392M712 0 194 480" strokeWidth=".7" />
        </g>
        <path d="M-124 376H142C226 376 204 316 292 316H696C750 316 759 252 818 252H976M-80 285H72C146 285 127 316 182 316H310M520 316C655 316 584 152 741 152H952" stroke="currentColor" opacity=".35" />
        {[[72,285],[142,376],[292,316],[696,316],[741,152],[847,252]].map(([x,y]) =>
          <g key={x} transform={`translate(${x} ${y})`}><circle r="5" fill="var(--background)" stroke="currentColor" /><circle r="1.75" fill="currentColor" /></g>)}
        <path d="M16 106h12m-6 -6v12M720 389h12m-6 -6v12M582 70h12m-6 -6v12" stroke="currentColor" opacity=".65" />
      </g>
    </svg>
    <BrandMark src={mark} className="flight-raven" />
  </div>;
}
