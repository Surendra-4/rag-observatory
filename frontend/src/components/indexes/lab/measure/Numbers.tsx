"use client";

import * as React from "react";
import { IndexTag } from "@/components/charts/IndexTag";
import { BEST, bestTrade, placesByTime, SAME, SAME_MEANS, sameAsAbove } from "@/components/charts/trade";
import { DataTable, useSorted, type Column } from "@/components/ui/DataTable";
import { Popover } from "@/components/ui/Popover";
import { GLOSSARY } from "@/lib/learn/glossary";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatShare, formatTime, formatWhole } from "@/lib/utils/format";
import { WhatIsMeasured } from "../Explained";
import { useRest } from "./Rest";
import { comparedIn, howSearched, measuredOf, type Run } from "./results";

/** The measures in the order of the columns. The first tell the most. */
const MEASURED = ["recall", "time", "compared", "p95", "questionsPerSecond", "size", "build"] as const;
type Measure = (typeof MEASURED)[number];
/** Those a phone has room for. */
const FIT = 3;

/** What a run has of each measure; nothing where it was not measured. */
const VALUES: Readonly<Record<Measure, (run: Run) => number | undefined>> = {
  recall: ({ benchmark }) => benchmark?.recall,
  time: ({ benchmark }) => benchmark?.time.median,
  compared: ({ benchmark }) => benchmark?.comparedShare,
  p95: ({ benchmark }) => benchmark?.time.p95,
  questionsPerSecond: ({ benchmark }) => benchmark?.questionsPerSecond,
  size: ({ index }) => index.bytes,
  build: ({ index }) => index.buildMs,
};

/** The measures that are about time, in milliseconds a question. */
const MS: Partial<Record<Measure, (run: Run) => number | undefined>> = {
  time: VALUES.time,
  p95: VALUES.p95,
  questionsPerSecond: ({ benchmark }) => (benchmark ? 1000 / benchmark.questionsPerSecond : undefined),
};

/** Every run with all that was measured. People can sort it by any column, and that one is drawn as bars too. */
export function Numbers({ runs }: { runs: readonly Run[] }) {
  const exact = runs.find(({ index }) => index.kind === "flat");
  /** By a measure that is about time. Of two times that are about the same, which one comes first is chance. */
  const placesBy = (id: Measure) => { const msOf = MS[id]; return msOf ? placesByTime(runs, msOf, exact) : new Map<Run, number>(); };
  const [byTime, byP95, bySpeed] = [placesBy("time"), placesBy("p95"), placesBy("questionsPerSecond")];
  // Of those that share a place, the one that finds the most comes first.
  const { rows, ...sorting } = useSorted([...runs].sort((a, b) => (VALUES.recall(b) ?? 0) - (VALUES.recall(a) ?? 0)), {
    name: ({ name }) => name, ...VALUES, time: (run) => byTime.get(run), p95: (run) => byP95.get(run),
    questionsPerSecond: (run) => -(bySpeed.get(run) ?? NaN), // who takes the least time answers the most
  }, { by: "time" });
  const best = bestTrade(measuredOf(runs))?.id;
  const barred = MEASURED.find((id) => id === sorting.sort?.by);
  const [msOf, places] = [barred && MS[barred], barred && placesBy(barred)];
  const { rest, toggle } = useRest(MEASURED.length - FIT);
  const head: Column[] = [{ label: "Index", sort: "name" }, ...MEASURED.map((id, i) => ({ label: GLOSSARY[id].name, sort: id, right: true, wideOnly: i >= FIT && !!rest }))];
  const longest = barred && Math.max(...runs.map((run) => VALUES[barred](run) ?? 0));
  return (
    <>
      <DataTable head={head} caption="What was measured of each index" compact pinFirst {...sorting}>
        {rows.map((run, i) => {
          const { id, index, benchmark } = run;
          const how = benchmark ? howSearched(index, benchmark) : "Not measured with these questions";
          const isSame = !!msOf && !!places && sameAsAbove(rows, i, places, msOf);
          // The exact scan is the vectors themselves: there is nothing to build, and nothing beside them.
          const none = index.kind === "flat" && "none";
          const printed: Record<Measure, React.ReactNode> = {
            recall: benchmark && formatShare(benchmark.recall),
            time: benchmark && formatTime(benchmark.time.median),
            compared: benchmark && comparedIn(benchmark, index),
            p95: benchmark && formatTime(benchmark.time.p95),
            questionsPerSecond: benchmark && formatWhole(benchmark.questionsPerSecond),
            size: none || formatBytes(index.bytes),
            build: none || formatTime(index.buildMs),
          };
          return (
            <tr key={id}>
              <td>
                <div className="flex w-[8rem] flex-col items-start [@container(min-width:34rem)]:w-[12rem] [@container(min-width:64rem)]:w-max">
                  <IndexTag kind={index.kind} name={index.name} term={null} focus={id === best} />
                  {how && <span className="text-sm text-fg-muted">{how}</span>}
                  {id === best && <span className="text-sm font-semibold text-accent-text">{BEST}</span>}
                </div>
              </td>
              {MEASURED.map((measure, i) => {
                const value = VALUES[measure](run);
                return (
                  <td key={measure} className={cn("whitespace-nowrap text-end tabular-nums", i >= FIT ? rest : rest && i === FIT - 1 && "max-sm:!pe-1")}>
                    {printed[measure]}
                    {measure === barred && (isSame ? <span className="block text-sm text-fg-muted max-sm:whitespace-normal">{SAME}</span> : !!longest && value !== undefined && (
                      <span aria-hidden="true" className={cn("ms-auto mt-1 block h-[3px] min-w-0.5", id === best ? "bg-accent" : "bg-ink")} style={{ width: `${(value / longest) * 100}%` }} />
                    ))}
                  </td>
                );
              })}
            </tr>
          );
        })}
      </DataTable>
      {toggle}
    </>
  );
}

/** What each column says, with its usual name. `note`: how the times were taken. */
export function Meanings({ note }: { note: string | undefined }) {
  return (
    <Popover title="What the numbers mean" align="end" className="w-[27rem]" trigger={<button type="button" className="link min-h-6 text-sm">What the numbers mean</button>}>
      <WhatIsMeasured measures={MEASURED} />
      {note && <p className="mt-4 border-t border-border pt-4 text-sm">{note} {SAME_MEANS}</p>}
    </Popover>
  );
}
