import * as React from "react";
import type { Square } from "@/lib/evaluate/worked";
import { cn } from "@/lib/utils/cn";

const BOX = "grid h-6 min-w-6 place-items-center rounded-[5px] border px-1 text-[0.8125rem] font-semibold leading-none tabular-nums";

/**
 * A few things in a row, those that count filled in: the passages from the top with the right ones, the statements of an answer
 * with the supported ones. They are drawn as the number of a source is.
 */
export function Squares({ squares, are, small, className }: { squares: readonly Square[]; /** What they are, in words. */ are: string; small?: boolean; className?: string }) {
  if (!squares.length) return null;
  const on = squares.filter((one) => one.on).map(({ label }) => label);
  return (
    <span role="img" aria-label={`${are}. ${on.length ? `Filled: ${on.join(", ")}` : "None is filled"}, of ${squares.length}.`} className={cn("flex flex-wrap", small ? "gap-[3px]" : "gap-1.5", className)}>
      {squares.map((one, i) => (
        <span key={i} aria-hidden="true" className={cn(BOX, small && "!h-[1.125rem] !min-w-[1.125rem] !text-[0.71875rem]", one.on ? "border-transparent bg-accent text-accent-fg forced-colors:border-[Highlight]" : "border-border-strong/60 text-fg-muted")}>{one.label}</span>
      ))}
    </span>
  );
}
