"use client";

import * as React from "react";
import { IndexTag } from "@/components/charts/IndexTag";
import { ScoreBar } from "@/components/charts/ScoreBar";
import { MarkChip } from "@/components/lab/map/MarkChip";
import type { DotName } from "@/components/lab/map/names";
import { howManyOf } from "@/lib/lab/words";
import { GLOSSARY } from "@/lib/learn/glossary";
import { MEASURES } from "@/lib/learn/indexes";
import { cn } from "@/lib/utils/cn";
import type { RoomIndex } from "../room";
import type { Entry } from "./found";

/** What the index found beside what the exact scan found, passage by passage. Without an index, the exact scan alone. */
export function FoundBeside({ own, exact, nameOf }: { own: List | null; exact: List; nameOf: (id: number) => DotName }) {
  return (
    <div className={cn("grid gap-x-10", own && "[@container(min-width:34rem)]:grid-cols-2")}>
      {own && <Found {...own} nameOf={nameOf} />}
      <Found {...exact} nameOf={nameOf} className={own ? "mt-9 [@container(min-width:34rem)]:mt-0" : undefined} />
    </div>
  );
}

type List = {
  index: RoomIndex;
  /** How many passages the question was compared with: the `passages` of the search. */
  compared: number;
  entries: readonly Entry[];
  /** Its scores come from short forms of the vectors, and none was checked with the full ones. */
  estimated?: boolean;
};

function Found({ index: { kind, name, count }, compared, entries, estimated, nameOf, className }: List & { nameOf: (id: number) => DotName; className?: string }) {
  const id = React.useId();
  const score = estimated ? "Estimated similarity" : GLOSSARY["cosine-similarity"].name;
  return (
    // Its name, its numbers and its passages are rows of the grid around it: they start level with those beside them, however long a name is.
    <section aria-labelledby={id} className={cn("row-span-3 grid min-w-0 grid-rows-subgrid", className)}>
      <h3 id={id}><IndexTag kind={kind} name={name} term={null} /></h3>
      <p className="flex items-baseline justify-between gap-3 text-sm text-fg-muted">
        <span>{MEASURES.compared.label} <span className="font-semibold tabular-nums text-fg">{howManyOf(compared, count)}</span></span>
        <span aria-hidden="true">{score}</span>
      </p>
      <ol className="mt-2 divide-y divide-border border-t border-border">
        {entries.map(({ mark, note }) => {
          const { title, detail, preview } = nameOf(mark.id);
          return (
            <li key={mark.id} className="flex items-start gap-3 py-3">
              <MarkChip mark={mark} />
              <div className="min-w-0 flex-1">
                <bdi dir="auto" className="block truncate font-display text-[1.0625rem] italic leading-snug">{title}</bdi>
                <div className="flex items-center justify-between gap-3 text-sm text-fg-muted">
                  <span>{detail}</span>
                  {/* A full bar is the same text. */}
                  {mark.score !== undefined && <ScoreBar label={score} score={mark.score} max={1} className="w-[4.5rem] shrink-0 [&>:last-child]:min-w-0" />}
                </div>
                {note && <p className="text-sm font-semibold">{note}</p>}
                {preview && <p dir="auto" className="mt-1 line-clamp-2 break-words text-[0.9375rem] leading-snug">{preview}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
