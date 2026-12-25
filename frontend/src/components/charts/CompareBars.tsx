import * as React from "react";
import type { IndexKind } from "@/lib/lab/types";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatShare, formatTime, formatWhole } from "@/lib/utils/format";
import { IndexTag } from "./IndexTag";

export type Compared = { id: string; kind: IndexKind; /** What it is called: its own name, or "Graph, 16 links". */ name: string; value: number };

const MEASURES = {
  /** Milliseconds. Less is better. */
  time: { print: formatTime, moreIsBetter: false },
  /** Bytes. Less is better. */
  size: { print: formatBytes, moreIsBetter: false },
  /** A share from 0 to 1, such as recall. More is better. */
  share: { print: formatShare, moreIsBetter: true },
  /** A number of things, such as the vectors compared for a question. An average is printed whole. Less is better. */
  count: { print: formatWhole, moreIsBetter: false },
  /** How many in a second, such as questions. More is better. */
  rate: { print: formatWhole, moreIsBetter: true },
} as const;

/** The best first. Equal ones stay in the order they came in. */
export function bestFirst(rows: readonly Compared[], measure: keyof typeof MEASURES): Compared[] {
  return [...rows].sort((a, b) => (MEASURES[measure].moreIsBetter ? b.value - a.value : a.value - b.value));
}

const GRID = "grid-cols-[minmax(0,1fr)_auto] gap-x-4 sm:grid-cols-[13rem_minmax(0,1fr)_5.5rem]";

/**
 * One measure of several indexes as bars from zero, the best first. The one the chart is about is coral, the exact scan is
 * ink, and a dashed line through all the bars shows where the exact scan lies.
 */
export function CompareBars({ label, measure, rows, focus }: {
  /** What is compared, for people who cannot see where the chart stands: "Build time". */
  label: string;
  measure: keyof typeof MEASURES;
  rows: readonly Compared[];
  /** Which one the chart is about, by its id. Left out, it is the best of those that are measured against the exact scan. */
  focus?: string | null;
}) {
  if (!rows.length) return <p className="text-fg-muted">Nothing to compare yet.</p>;
  const { print } = MEASURES[measure];
  const full = measure === "share" ? 1 : Math.max(...rows.map((row) => row.value));
  const percent = (value: number) => `${full > 0 ? (value / full) * 100 : 0}%`;
  const exact = rows.find((row) => row.kind === "flat");
  // The exact scan builds nothing and stores nothing extra, and a line at zero would say no more than the bars do.
  const line = rows.length > 1 && exact && exact.value > 0 ? percent(exact.value) : null;
  const sorted = bestFirst(rows, measure);
  const about = focus === undefined ? (rows.length > 1 ? sorted.find((row) => row !== exact)?.id : null) : focus;
  return (
    <figure aria-label={label} className="max-w-3xl">
      {line && (
        // On a phone it would stand over the numbers and seem to be their title, so there the line is named below.
        <p aria-hidden="true" className={cn("hidden text-[0.8125rem] text-fg-muted sm:grid", GRID)}>
          <span className="relative col-start-2 h-5"><span className="absolute whitespace-nowrap" style={{ left: line, transform: `translateX(-${line})` }}>Exact scan</span></span>
        </p>
      )}
      <ol>
        {sorted.map(({ id, kind, name, value }) => (
          <li key={id} className={cn("grid items-center", GRID)}>
            <IndexTag kind={kind} name={name} term={null} focus={id === about} className="py-1.5 text-[0.9375rem]" />
            <span className={cn("text-right tabular-nums sm:order-last", id === about ? "font-display text-xl leading-none text-accent-text" : "text-sm font-semibold")}>{print(value)}</span>
            {/* A row leaves no gap to the next one, so that the pieces of the axis and of the line meet. */}
            <span className="relative col-span-2 h-6 self-stretch sm:col-span-1 sm:h-auto sm:min-h-10">
              <svg aria-hidden="true" className="absolute inset-0 h-full w-full overflow-visible">
                <svg y="50%" overflow="visible">
                  {value > 0 && <rect y={-5} height={10} fill={`rgb(var(--${id === about ? "accent" : kind === "flat" ? "ink" : "border-strong"}))`} style={{ width: `max(${percent(value)}, 2px)` }} />}
                </svg>
                <rect x={-0.5} width={1} height="100%" fill="rgb(var(--border-strong))" />
                {line && <line x1={line} x2={line} y1="0" y2="100%" stroke="rgb(var(--ink))" strokeDasharray="2 3" />}
              </svg>
            </span>
          </li>
        ))}
      </ol>
      {line && <p className="mt-1 text-sm text-fg-muted sm:hidden">The dashed line is the exact scan.</p>}
    </figure>
  );
}
