"use client";

import * as React from "react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { MEASURED, MEASURED_TURN } from "@/lib/learn/measured";
import { CORAL, FINE, INK, PAPER } from "./marks";
import { Captioned, Picture } from "./Picture";

const HEIGHT = 112;
const TALLEST = Math.max(...Object.values(MEASURED_TURN).flat(2));
const PART = 62;
const BAR = 5;
const PITCH = 6.5;

const WAYS = {
  asTheyCome: { label: "As they come", shown: "As the vectors come, no number of a part stands out: a code has to describe them all." },
  turned: { label: "Turned", shown: `Once they are turned, one or two numbers of each part hold most of the differences. ${MEASURED.rotatedLoss}` },
} as const;

type Vectors = keyof typeof WAYS;

/** How much the vectors differ in each number of four parts, before and after the turn. */
export function Turn() {
  const [vectors, setVectors] = React.useState<Vectors>("asTheyCome");
  return (
    <Captioned live caption={`4 of the 48 parts, as measured. ${WAYS[vectors].shown}`}>
      <Picture kind="opq" signs={["differs"]}>
        <svg viewBox={`0 0 240 ${HEIGHT + 4}`} className="block w-full overflow-visible">
          {MEASURED_TURN[vectors].map((part, p) => (
            <g key={p}>
              <rect x={p * PART} y={0} width={PART - 8} height={HEIGHT} fill={PAPER} stroke={FINE} strokeWidth={0.75} />
              {part.map((share, i) => (
                // Every bar is as high as the tallest and is pressed down to its share, for only that can glide in every browser.
                <rect
                  key={i} x={p * PART + 2 + i * PITCH} y={0} width={BAR} height={HEIGHT} fill={vectors === "turned" && i === 0 ? CORAL : INK}
                  className="origin-bottom [transform-box:fill-box] motion-safe:transition-[transform,fill] motion-safe:duration-500" style={{ transform: `scaleY(${share / TALLEST})` }}
                />
              ))}
            </g>
          ))}
        </svg>
      </Picture>
      <SegmentedControl<Vectors>
        label="The vectors" value={vectors} onChange={setVectors} className="mt-3"
        options={(Object.keys(WAYS) as Vectors[]).map((value) => ({ value, label: WAYS[value].label }))}
      />
    </Captioned>
  );
}
