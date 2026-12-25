import * as React from "react";
import { STATIONS, type Station } from "@/lib/lab/compose";
import { recipeFor } from "@/lib/lab/recipes";
import { CHECK_WORDS } from "@/lib/learn/parts";
import { CORAL, FINE, INK, LINE, PALE } from "./marks";
import { Captioned } from "./Picture";

const PEN = { fill: "none", stroke: INK, strokeWidth: LINE, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** What happens at each station, as a sign: a turned block, dots in cells, a code of four, linked dots, and a tick for the check. */
const SIGNS: Record<Station | "check", React.ReactNode> = {
  change: <><path d="M-8-4.5H4.5V8H-8Z" {...PEN} stroke={FINE} strokeDasharray="2 2.5" strokeLinecap="butt" /><rect x={-5} y={-7.5} width={12.5} height={12.5} {...PEN} stroke={CORAL} fill={PALE} transform="rotate(24)" /></>,
  sort: <>{[[-5, -4], [5, 4.5]].map(([x, y]) => <g key={x}><circle cx={x} cy={y} r={5.5} {...PEN} /><path d={`M${x - 1.8} ${y}h.01M${x + 1.8} ${y}h.01`} {...PEN} stroke={CORAL} strokeWidth={2.75} /></g>)}</>,
  keep: <><path d="M-9-6.5H9V6.5H-9Z" {...PEN} /><path d="M-5.5-3v6M-2-3v6M2-3v6M5.5-3v6" {...PEN} stroke={CORAL} strokeWidth={2} strokeLinecap="butt" /></>,
  visit: <><path d="M-7 5 0-6 7 5" {...PEN} /><path d="M-7 5h.01M0-6h.01M7 5h.01" {...PEN} stroke={CORAL} strokeWidth={5} /></>,
  check: <path d="M-6 0.5-2 5 6.5-5" {...PEN} stroke={CORAL} strokeWidth={2} />,
};

const { params } = recipeFor("custom");

/** The stations every vector passes, one below the other, with the parts there are to choose from. */
export function Stations() {
  const stops = STATIONS.map((station) => {
    const { label, choices = [] } = params.find(({ key }) => key === station)!;
    return { id: station, name: label, parts: choices.slice(1).map((choice) => choice.label).join(", ") };
  });
  return (
    <Captioned caption="The stations in their order, with the parts there are at each.">
      <ol>
        {[...stops, { id: "check" as const, name: CHECK_WORDS.name, parts: "" }].map(({ id, name, parts }) => (
          <li key={id} className="group grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-3.5 pb-4 last:pb-0">
            <span aria-hidden="true" className="relative">
              <span className="absolute -bottom-4 left-1/2 top-10 w-px -translate-x-1/2 bg-fg/40 group-last:hidden" />
              <svg viewBox="-16 -16 32 32" className="block h-10 w-10"><circle r={15} fill="rgb(var(--surface))" stroke={FINE} strokeWidth={1} />{SIGNS[id]}</svg>
            </span>
            <span className="self-center leading-snug">
              <span className="block font-semibold">{name}</span>
              {parts && <span className="block text-fg-muted">{parts}</span>}
            </span>
          </li>
        ))}
      </ol>
    </Captioned>
  );
}
