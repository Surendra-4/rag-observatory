import * as React from "react";
import { TermPill } from "@/components/ui/Term";
import type { IndexKind } from "@/lib/lab/types";
import { cn } from "@/lib/utils/cn";
import { indexInk, indexName, indexShape, indexTerm } from "./indexKinds";
import { MarkPaths } from "./MarkPaths";

/**
 * The mark of a kind of index in ink, as large as the text around it. It has no name of its own, so it always goes beside
 * one. In a figure about one of several, `focus` is true for that one, which is coral, and false for the others, whose ink is
 * lighter; only the exact scan, which all are measured against, stays as it is. `ring` parts it from whatever it lies on.
 */
export function IndexMark({ kind, focus, ring, className }: { kind: IndexKind; focus?: boolean; ring?: boolean; className?: string }) {
  const shape = indexShape(kind);
  const colour = `rgb(var(--${focus ? "accent" : focus === undefined || kind === "flat" ? "ink" : "fg-muted"}))`;
  return (
    <svg
      viewBox="-8 -8 16 16" width="1em" height="1em" aria-hidden="true" strokeLinejoin="round"
      className={cn("shrink-0 overflow-visible", className)} style={{ color: colour }}
    >
      {ring && <path d={shape} fill="rgb(var(--bg))" stroke="rgb(var(--bg))" strokeWidth={5} />}
      <MarkPaths shape={shape} ink={indexInk(kind)} />
    </svg>
  );
}

/**
 * A kind of index by sight and by name: "Graph" with "HNSW" small beside it. `name` is what a person called their own
 * one. `term` takes the place of the small word, for a pill that explains it; null leaves it out. `focus` as in `IndexMark`.
 */
export function IndexTag({ kind, name = indexName(kind), term, focus, className }: { kind: IndexKind; name?: string; term?: React.ReactNode; focus?: boolean; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-start gap-2.5", className)}>
      {/* In the middle of the first line, also when a long name takes several. */}
      <IndexMark kind={kind} focus={focus} className="mt-[calc((1lh-1em)/2)]" />
      <span className="min-w-0 text-pretty break-words">
        <bdi className={cn("font-semibold", term !== null && "me-2")}>{name}</bdi>
        {/* The gap belongs to the name, so that a pill on a line of its own begins where the name does. The pill is as high as
            the line. It takes no height of its own, so that lines with and without one are the same. */}
        {term !== null && <span className="relative -top-px -my-1 inline-flex align-middle">{term ?? <TermPill term={indexTerm(kind)} />}</span>}
      </span>
    </span>
  );
}
