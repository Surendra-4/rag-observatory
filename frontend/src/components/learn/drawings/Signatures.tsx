"use client";

import * as React from "react";
import { Slider } from "@/components/ui/Slider";
import { CORAL, FINE, INK, line, LINE, PAPER, Question } from "./marks";
import { Captioned, Picture } from "./Picture";
import type { Point } from "./plane";
import { ANGLES, PLANES, sharedWith, signatureOf } from "./bits";

const MIDDLE = 66;
const RADIUS = 52;
/** The question lies up and to the right of the middle. */
const QUESTION_AT = -52;

/** A place on the circle, or `out` beyond it, by its angle from the question. */
function onCircle(angle: number, out = 0): Point {
  const turn = ((QUESTION_AT + angle) * Math.PI) / 180;
  return [MIDDLE + (RADIUS + out) * Math.cos(turn), MIDDLE + (RADIUS + out) * Math.sin(turn)];
}

const ROWS = 16;
const ROW = 20;
const BITS = 152;
const BIT = 11;

/** Random planes, and for each vector on which side of them it lies. More planes tell the vectors apart more finely. */
export function Signatures() {
  const [planes, setPlanes] = React.useState(3);
  const shared = sharedWith(planes);
  const inOrder = shared.every((bits, i) => i === 0 || bits < shared[i - 1]);
  return (
    <Captioned live caption={`Vector 1 shares ${shared[0]} of ${planes} bits with the question, vector 6 shares ${shared[5]}. ${inOrder ? "A nearer vector always shares more, so the order is right." : "Some share no fewer than a nearer one, so the order is not right yet."}`}>
      <Picture kind="lsh" signs={["question", "plane", "sameSide", "otherSide"]}>
        <svg viewBox="0 0 240 132" className="block w-full overflow-visible">
          <circle cx={MIDDLE} cy={MIDDLE} r={RADIUS} fill={PAPER} stroke={INK} strokeWidth={LINE} />
          {PLANES.slice(0, planes).map((plane, i) => (
            // The newest one stands out, and so does the bit it gives.
            <path key={plane} d={line(onCircle(plane), onCircle(plane + 180))} stroke={i === planes - 1 ? CORAL : FINE} strokeWidth={i === planes - 1 ? 1.75 : 1} />
          ))}
          <rect x={BITS + (planes - 1) * BIT} y={ROWS - 13} width={BIT - 2} height={2} fill={CORAL} />
          {ANGLES.map((angle, vector) => {
            const [x, y] = onCircle(angle);
            const [besideX, besideY] = onCircle(angle, 11);
            const row = ROWS + vector * ROW;
            return (
              <g key={angle}>
                <circle cx={x} cy={y} r={3} fill={INK} />
                {[[besideX, besideY], [BITS - 10, row]].map(([left, top]) => <text key={left} x={left} y={top + 4} textAnchor="middle" fontSize={11} fill="rgb(var(--fg-muted))">{vector + 1}</text>)}
                {signatureOf(angle, planes).map((same, bit) => (
                  <rect key={bit} x={BITS + bit * BIT} y={row - 5} width={BIT - 2} height={BIT - 2} fill={same ? INK : "none"} stroke={INK} strokeWidth={0.75} />
                ))}
              </g>
            );
          })}
          <Question at={onCircle(0)} />
        </svg>
      </Picture>
      <Slider label="Planes" min={1} max={PLANES.length} value={planes} onChange={setPlanes} className="mt-3" />
    </Captioned>
  );
}
