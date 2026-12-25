"use client";

import * as React from "react";
import { LineKey, ScoreBar } from "@/components/charts/ScoreBar";
import { WhatIsMeasured } from "@/components/indexes/lab/Explained";
import { Popover } from "@/components/ui/Popover";
import { EXAMPLE_LIBRARY_NOTE } from "@/lib/learn/example";
import { INDEXES, MEASURES, PASSAGES_AS_QUESTIONS, type MeasureKey } from "@/lib/learn/indexes";
import { howManyOf } from "@/lib/lab/words";
import { cn } from "@/lib/utils/cn";
import { formatShare, formatTime, plural } from "@/lib/utils/format";
import { COUNT, PASSAGES_ASKED, QUESTIONS } from "./example";
import type { ExactTime, Tally } from "./measure";
import { SMALL_LINK } from "./shape";
import type { Kind, Result } from "./useRecipe";

/** An index in a line: "Finds 80%, compares 17, takes 0.018 ms". */
export function inShort({ recall, compared }: Tally, ms: number | null): string {
  return `Finds ${formatShare(recall)}, compares ${howManyOf(compared, COUNT)}${ms === null ? "" : `, takes ${formatTime(ms)}`}`;
}

/**
 * What an index finds and what that costs. Before there is an index there is nothing to read. It says that these are averages,
 * and over how many questions, because the map beside it speaks of one question alone.
 */
export function Numbers({ kind, result, exact }: { kind: Kind; result: Result | null; exact: ExactTime }) {
  return (
    <>
      {result && <Bars kind={kind} result={result} exact={exact} />}
      <p role="status" className={cn(result && "mt-3 min-h-12")}>
        {result && `On average over ${QUESTIONS.length + PASSAGES_ASKED} questions it finds ${result.recall === 1 ? "all" : formatShare(result.recall)} of the true nearest and compares ${howManyOf(result.compared, COUNT)} of the passages.`}
      </p>
    </>
  );
}

/** The numbers as bars on which the exact scan is a line. The time comes a moment after the others, into the room it has. */
function Bars({ kind, result, exact }: { kind: Kind; result: Result; exact: ExactTime }) {
  const { name } = INDEXES[kind];
  const look = { className: "[&_rect]:transition-[width] [&_rect]:duration-200" };
  const against = "the exact scan";
  const ms = result.time?.ms ?? null;
  const rows: Array<[MeasureKey, React.ReactNode]> = [
    ["recall", <ScoreBar key="recall" label={`Recall of ${name}`} share={result.recall} against={{ name: against, share: 1 }} {...look} />],
    ["compared", <ScoreBar key="compared" label={`Compared by ${name}`} count={result.compared} max={COUNT} against={{ name: against, count: COUNT }} {...look} />],
    // It waits for the time of the exact scan, or it would get another length when that comes.
    ["time", ms !== null && (exact.ms !== null || exact.error) && (
      <ScoreBar
        label={`Time per question of ${name}`} ms={ms} max={Math.max(ms, exact.ms ?? 0)} against={exact.ms === null ? undefined : { name: against, ms: exact.ms }}
        dropped={!result.timed} {...look}
      />
    )],
  ];
  return (
    <div className="text-sm">
      <p className="mb-1.5"><LineKey /></p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5">
        {rows.map(([measure, bar]) => (
          <React.Fragment key={measure}>
            <dt className="text-fg-muted">{MEASURES[measure].label}</dt>
            <dd className="flex h-6 min-w-0 items-center">{bar ? <span className="min-w-0 flex-1">{bar}</span> : <span className="h-1 flex-1 bg-border" />}</dd>
          </React.Fragment>
        ))}
      </dl>
    </div>
  );
}

const EXPLAINED: readonly MeasureKey[] = ["recall", "compared", "time", "build", "size"];

/** What each number is and how it came about. `note`: how the clock was read, once it was. */
export function Meanings({ note }: { note: string | undefined }) {
  return (
    <Popover title="What the numbers mean" className="w-[27rem]" trigger={<button type="button" className={SMALL_LINK}>What the numbers mean</button>}>
      <WhatIsMeasured measures={EXPLAINED} />
      <p className="mt-4 border-t border-border pt-4">{EXAMPLE_LIBRARY_NOTE.text}</p>
      <p className="mt-3 text-sm text-fg-muted">
        Measured with the {plural(QUESTIONS.length, "question")} of the example and {plural(PASSAGES_ASKED, "passage")} used as questions. {PASSAGES_AS_QUESTIONS}
        {note && ` ${note}`}
      </p>
    </Popover>
  );
}
