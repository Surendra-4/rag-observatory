import * as React from "react";
import { CloseIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import type { Mark } from "./marks";

const LOOKS = {
  found: "border-accent",
  instead: "border-border-strong text-fg-muted",
  missed: "border-dashed border-fg",
} as const;

/** A passage's number in the ring it has on the map, or a cross in a dashed one if the index missed it. */
export function MarkChip({ mark, className, style }: { mark: Mark; className?: string; style?: React.CSSProperties }) {
  return (
    <span data-mark={mark.kind} style={style} className={cn("grid h-6 min-w-6 shrink-0 place-items-center rounded-full border-[1.5px] px-1 text-[0.8125rem] font-semibold leading-none [font-variant-numeric:tabular-nums]", LOOKS[mark.kind], className)}>
      {mark.kind === "missed" ? <CloseIcon className="-mx-0.5 h-3 w-3" strokeWidth={2.5} /> : mark.place}
    </span>
  );
}

/** The same in small, for beside a dot on the map. The ground behind it keeps it readable over a line. */
export function MarkNumber({ mark, className, style }: { mark: Mark; className?: string; style?: React.CSSProperties }) {
  return (
    <span
      data-mark={mark.kind} style={style}
      className={cn("grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-bg/85 px-0.5 text-[0.8125rem] font-semibold leading-none [font-variant-numeric:tabular-nums]", mark.kind === "instead" ? "text-fg-muted" : "text-fg", className)}
    >
      {mark.kind === "missed" ? <CloseIcon className="h-2.5 w-2.5" strokeWidth={3} /> : mark.place}
    </span>
  );
}

/** The ring around the dot of a passage that was found, returned in the place of a closer one, or missed. */
export const RINGS: Readonly<Record<Mark["kind"], React.SVGProps<SVGCircleElement>>> = {
  found: { stroke: "rgb(var(--accent))", strokeWidth: 1.75 },
  instead: { stroke: "rgb(var(--border-strong))", strokeWidth: 1.5 },
  missed: { stroke: "rgb(var(--ink))", strokeWidth: 1.5, strokeDasharray: "3 2.5" },
};
