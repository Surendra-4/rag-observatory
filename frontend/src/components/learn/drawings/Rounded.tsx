"use client";

import * as React from "react";
import { Slider } from "@/components/ui/Slider";
import { recipeFor } from "@/lib/lab/recipes";
import { SETTINGS } from "@/lib/learn/indexes";
import { formatShare } from "@/lib/utils/format";
import { CORAL, FINE, INK, PAPER } from "./marks";
import { Captioned, Picture } from "./Picture";

/** Eight made-up numbers of one vector, each with the smallest and the largest that all vectors have at its position. */
const NUMBERS: ReadonlyArray<{ number: number; smallest: number; largest: number }> = [
  { number: 0.042, smallest: -0.11, largest: 0.13 }, { number: -0.051, smallest: -0.08, largest: 0.09 },
  { number: 0.018, smallest: -0.14, largest: 0.1 }, { number: 0.121, smallest: -0.09, largest: 0.15 },
  { number: -0.012, smallest: -0.06, largest: 0.08 }, { number: -0.088, smallest: -0.12, largest: 0.07 },
  { number: 0.067, smallest: -0.1, largest: 0.12 }, { number: 0.003, smallest: -0.07, largest: 0.11 },
];

/** Which of the equal steps between the smallest and the largest a number lies in, counted from the smallest. */
export const stepOf = ({ number, smallest, largest }: (typeof NUMBERS)[number], steps: number) =>
  Math.min(Math.floor(((number - smallest) / (largest - smallest)) * steps), steps - 1);

const HEIGHT = 124;
const y = (number: number) => 64 - number * 400;
const COLUMN = 30;
const WIDTH = 16;

/** Numbers rounded to steps, each on a scale of its own. With more bits the steps get smaller, and what is kept comes closer to the number. */
export function Rounded() {
  const { min, max, step } = recipeFor("sq").params.find(({ key }) => key === "sq_bits")!;
  const [bits, setBits] = React.useState(min);
  const steps = 2 ** bits;
  return (
    <Captioned live caption={`Only the number of the step is kept, one of ${steps}. These 8 numbers take ${(NUMBERS.length * bits) / 8} bytes instead of 32, and each is off by ${formatShare(1 / (2 * steps))} of its range at most.`}>
      <Picture kind="sq" signs={["number", "step"]}>
        <svg viewBox={`0 0 240 ${HEIGHT + 14}`} className="block w-full overflow-visible">
          {NUMBERS.map((one, i) => {
            const x = i * COLUMN + (COLUMN - WIDTH) / 2;
            const { number, smallest, largest } = one;
            const size = (y(smallest) - y(largest)) / steps;
            const kept = stepOf(one, steps);
            return (
              <g key={i}>
                <rect x={x} y={y(largest)} width={WIDTH} height={y(smallest) - y(largest)} fill={PAPER} stroke={FINE} strokeWidth={1} />
                <path d={Array.from({ length: steps + 1 }, (_, line) => `M${x} ${(y(smallest) - line * size).toFixed(2)}h${WIDTH}`).join("")} stroke={FINE} strokeWidth={0.5} />
                <rect x={x} y={y(smallest) - (kept + 1) * size} width={WIDTH} height={Math.max(size, 1)} fill={CORAL} />
                <path d={`M${x - 6} ${y(number)}h5M${x + WIDTH + 1} ${y(number)}h5`} stroke={INK} strokeWidth={1.5} strokeLinecap="round" />
                <text x={x + WIDTH / 2} y={HEIGHT + 11} textAnchor="middle" fontSize={11} fill="rgb(var(--fg-muted))">{kept}</text>
              </g>
            );
          })}
        </svg>
      </Picture>
      <Slider label={SETTINGS.sq_bits.label} min={min} max={max} step={step} value={bits} onChange={setBits} className="mt-3" />
    </Captioned>
  );
}
