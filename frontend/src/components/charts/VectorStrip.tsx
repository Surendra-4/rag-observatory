import * as React from "react";
import { formatComponent, plural } from "@/lib/utils/format";

/** A longer vector goes on in the next line, so that its bars can still be told apart. */
const PER_LINE = 512;
/** A shorter one does not fill the line, so that its bars stay bars. */
const FEWEST = 48;

/** "384 numbers, from −0.142 to 0.167. The first five: 0.031, −0.012, 0.088, −0.054, 0.007." */
export function describeVector(values: ArrayLike<number>): string {
  const all = Array.from(values);
  const [least, most] = [Math.min(...all), Math.max(...all)].map(formatComponent);
  const count = plural(all.length, "number");
  if (least === most) return `${count}, ${all.length === 1 ? least : `all ${least}`}.`;
  if (all.length <= 5) return `${count}: ${all.map(formatComponent).join(", ")}.`;
  return `${count}, from ${least} to ${most}. The first five: ${all.slice(0, 5).map(formatComponent).join(", ")}.`;
}

/** A vector as what it is, a list of numbers: a thin bar for each, up from the middle line if it is more than zero and down if it is less. */
export function VectorStrip({ label, values }: {
  /** Whose vector it is: "The vector of passage 12". */
  label: string;
  values: ArrayLike<number>;
}) {
  if (!values.length) return <p className="text-fg-muted">No numbers to show.</p>;
  const all = Array.from(values);
  const furthest = Math.max(...all.map(Math.abs)) || 1;
  const across = Math.max(Math.min(all.length, PER_LINE), FEWEST);
  return (
    <figure aria-label={label}>
      {Array.from({ length: Math.ceil(all.length / PER_LINE) }, (_, line) => (
        <svg key={line} aria-hidden="true" viewBox={`0 -1 ${across} 2`} preserveAspectRatio="none" className="h-16 w-full">
          <path d={`M0 0H${across}`} stroke="rgb(var(--border-strong))" vectorEffect="non-scaling-stroke" />
          <path d={all.slice(line * PER_LINE, (line + 1) * PER_LINE).map((value, i) => `M${i + 0.5} 0V${(-value / furthest).toFixed(4)}`).join("")} stroke="rgb(var(--ink))" strokeWidth={0.65} />
        </svg>
      ))}
      <p className="mt-2 text-sm tabular-nums text-fg-muted">{describeVector(values)}</p>
    </figure>
  );
}
