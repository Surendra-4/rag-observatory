"use client";

import * as React from "react";
import { IndexTag } from "@/components/charts/IndexTag";
import { Scatter } from "@/components/charts/Scatter";
import { aboutTheSame, bestTrade, placesByTime, SAME, SAME_MEANS, sameAsAbove, type Measured } from "@/components/charts/trade";
import { DataTable, useSorted } from "@/components/ui/DataTable";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Figure } from "@/components/ui/Figure";
import { Popover } from "@/components/ui/Popover";
import { Facts } from "@/components/ui/Section";
import { Thread, ThreadStep, type StepStatus } from "@/components/ui/Thread";
import type { Benchmark, LabIndex } from "@/lib/lab/client";
import { applying, EVERY_RECIPE, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { GLOSSARY } from "@/lib/learn/glossary";
import { INDEXES, MEASURES, type MeasureKey } from "@/lib/learn/indexes";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber, formatShare, formatTime, formatWhole } from "@/lib/utils/format";
import { WhatIsMeasured } from "./Explained";
import { useRest } from "./measure/Rest";
import { comparedIn } from "./measure/results";
import { calledFor, usualTerm } from "./plan";
import { asLong, groupsIn, growth, NEAREST, outcome, QUESTIONS, vectorBytes } from "./stress";
import type { Ending, StressRun, StressStep } from "./stressRuns";

type Finished = StressStep & { index: LabIndex; benchmark: Benchmark };

const finishedIn = (run: StressRun): Finished[] => run.steps.filter((step): step is Finished => step.index !== null && step.benchmark !== null);

const asMeasured = ({ kind, settings, benchmark }: Finished): Measured => ({ id: kind, kind, name: calledFor(kind, settings), recall: benchmark.recall, ms: benchmark.time.median });

/** Why what is not done was not done. */
const WHY: Partial<Record<Ending, string>> = {
  stopped: "You stopped the test.",
  left: "You left this page.",
  hidden: "This tab was out of sight for 15 minutes.",
  failed: "There were no vectors to build it over.",
};

const WAITS = "Another index in this tab is being built or measured first.";

/** The test, step by step: what each one did, and how it was measured. */
export function Steps({ run }: { run: StressRun }) {
  const { size, steps, waits, madeMs, ending } = run;
  const made: StepStatus = madeMs !== null ? "done" : ending === null ? "running" : ending === "failed" ? "failed" : "skipped";
  const makingIs = {
    done: `${QUESTIONS} questions as well, and the true nearest ${NEAREST} of each, in ${formatTime(madeMs ?? 0)}.`,
    running: waits ? WAITS : "This takes a moment.",
    failed: run.error,
    skipped: ending && WHY[ending],
    waiting: null,
  };
  return (
    <Thread level={3} title="Step by step" className="min-w-0" remember="stress">
      <ThreadStep id="vectors" n={1} name={`Make ${formatNumber(size.count)} vectors`} status={made} result={makingIs[made]} about={GLOSSARY.synthetic.definition}>
        <Facts
          rows={[
            ["Numbers in each vector", formatNumber(size.dim)],
            ["Groups they lie in", formatNumber(groupsIn(size))],
            ["Memory for one copy", formatBytes(vectorBytes(size))],
          ]}
        />
      </ThreadStep>
      {steps.map((step, i) => <IndexStep key={step.kind} n={i + 2} step={step} dim={size.dim} ending={ending} />)}
    </Thread>
  );
}

function IndexStep({ n, step, dim, ending }: { n: number; step: StressStep; dim: number; ending: Ending | null }) {
  const { kind, settings, status, benchmark } = step;
  // Cut short in the middle, it is neither done nor something that did not run.
  const cut = status === "skipped" && step.doing !== null;
  const facts = [...settingsOf(step), ...measuresOf(step)];
  return (
    <ThreadStep
      id={kind} n={n} {...usualTerm(kind, settings, dim)} name={calledFor(kind, settings)} status={status} standing={cut ? "Stopped." : undefined} result={resultOf(step, ending, cut)}
      about={INDEXES[kind].idea}
    >
      {facts.length > 0 && <Facts rows={facts} />}
      {benchmark && <p className="text-sm text-fg-muted">{benchmark.timing.note}</p>}
    </ThreadStep>
  );
}

function resultOf({ kind, status, doing, progress, index, benchmark, error }: StressStep, ending: Ending | null, cut: boolean): string | null {
  if (status === "failed") return error;
  if (status === "done" && benchmark && index) {
    const took = `${formatTime(benchmark.time.median)} a question`;
    return kind === "flat" ? `${took}.` : `Found ${formatShare(benchmark.recall)} in ${took}. Built in ${formatTime(index.buildMs)}.`;
  }
  if (cut) return `${ending ? `${WHY[ending]} ` : ""}It was ${doing === "building" ? `${progress}% built` : doing === "measuring" ? "built, but not measured" : "about to start"}.`;
  if (status === "skipped") return (ending && WHY[ending]) ?? null;
  if (status !== "running") return null;
  if (doing === "waiting") return WAITS;
  return doing === "measuring" ? `Asking it ${QUESTIONS} questions.` : doing === "building" ? `${progress}% built.` : "Starting.";
}

const settingsOf = ({ kind, settings }: StressStep): Array<[string, string]> =>
  applying(recipeFor(kind), settings).map(({ key, label, choices }) => [label, choices?.find(({ value }) => value === settings[key])?.label ?? formatNumber(settings[key])]);

function measuresOf({ kind, index, benchmark }: StressStep): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (benchmark && index) {
    const { recall, time, questionsPerSecond } = benchmark;
    rows.push(
      [MEASURES.recall.label, formatShare(recall)],
      [MEASURES.time.label, formatTime(time.median)],
      ["The slowest question", formatTime(time.slowest)],
      [MEASURES.questionsPerSecond.label, formatWhole(questionsPerSecond)],
      [MEASURES.compared.label, comparedIn(benchmark, index)],
    );
  }
  // The exact scan is the vectors themselves: there is nothing to build, and nothing beside them.
  if (index && kind !== "flat") rows.push([MEASURES.build.label, formatTime(index.buildMs)], [MEASURES.size.label, formatBytes(index.bytes)]);
  return rows;
}

/** What was measured so far: in a sentence, as a chart and as a table. */
export function Results({ run }: { run: StressRun }) {
  const { size: { count, dim }, ending, error } = run;
  const finished = React.useMemo(() => finishedIn(run), [run]);
  const measured = React.useMemo(() => finished.map(asMeasured), [finished]);
  const sentence = outcome(measured);
  const title = `Results on ${formatNumber(count)} made-up vectors`;
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="font-display text-[1.375rem] leading-tight">{title}</h3>
      {ending === "failed" && <ErrorBox className="mt-3" title="The vectors could not be made" error={error ? new Error(error) : null} />}
      {sentence ? (
        <>
          {/* The number and its unit stay in one line. */}
          <Figure className="mt-5" caption={<span>{sentence.replace(" ms", "\u00a0ms")}</span>}>
            <Scatter label="Recall against time per question, on made-up vectors" indexes={measured} />
          </Figure>
          <Table rows={finished} caption={`Every index over ${formatNumber(count)} made-up vectors of ${formatNumber(dim)} numbers`} />
        </>
      ) : ending === null ? (
        <p className="mt-2 text-fg-muted">The first comparison appears here once the exact scan and one other index are measured.</p>
      ) : ending !== "failed" && (
        <p className="mt-2 text-fg-muted">The test ended before there were two indexes to compare.</p>
      )}
    </section>
  );
}

/** A cell with a number: "1.6 MB" stays in one line. */
const NUMBER = "whitespace-nowrap text-end tabular-nums";

const TABLE: readonly MeasureKey[] = ["recall", "time", "compared", "build", "size"];
/** Those a phone has room for. */
const FIT = 3;

function Table({ rows, caption }: { rows: readonly Finished[]; caption: string }) {
  const msOf = (row: Finished) => row.benchmark.time.median;
  const places = placesByTime(rows, msOf, rows.find(({ kind }) => kind === "flat"));
  /** Coral here as in the figure above. */
  const best = bestTrade(rows.map(asMeasured))?.id;
  const { rest, toggle } = useRest(TABLE.length - FIT);
  const [last, left] = [cn(NUMBER, rest && "max-sm:!pe-1"), cn(NUMBER, rest)];
  // Of those that share a place, the one that finds the most comes first.
  const { rows: sorted, sort, onSort } = useSorted([...rows].sort((a, b) => b.benchmark.recall - a.benchmark.recall), {
    index: (row) => calledFor(row.kind, row.settings),
    recall: (row) => row.benchmark.recall,
    time: (row) => places.get(row),
    compared: (row) => row.benchmark.comparedShare,
    build: (row) => row.index.buildMs,
    size: (row) => row.index.bytes,
  }, { by: "time" });
  return (
    <div className="mt-8">
      <DataTable
        caption={caption} compact pinFirst sort={sort} onSort={onSort}
        head={[{ label: "Index", sort: "index" }, ...TABLE.map((key, i) => ({ label: MEASURES[key].label, right: true, sort: key, wideOnly: i >= FIT && !!rest }))]}
      >
        {sorted.map(({ kind, settings, index, benchmark }, i) => (
          <tr key={kind}>
            {/* On a phone the other columns would leave a name one word to a line. */}
            <td><div className="min-w-[8rem]"><IndexTag kind={kind} name={calledFor(kind, settings)} term={null} focus={kind === best} /></div></td>
            <td className={NUMBER}>{formatShare(benchmark.recall)}</td>
            <td className={NUMBER}>{formatTime(benchmark.time.median)}{sort?.by === "time" && sameAsAbove(sorted, i, places, msOf) && <span className="block text-sm text-fg-muted max-sm:whitespace-normal">{SAME}</span>}</td>
            <td className={last}>{comparedIn(benchmark, index)}</td>
            <td className={left}>{kind === "flat" ? "none" : formatTime(index.buildMs)}</td>
            <td className={left}>{kind === "flat" ? "none" : formatBytes(index.bytes)}</td>
          </tr>
        ))}
      </DataTable>
      {toggle}
      <Popover title="What is measured" trigger={<button type="button" className="link mt-3 min-h-6 text-sm">What these numbers mean</button>}>
        <WhatIsMeasured measures={TABLE} />
        <p className="mt-4 border-t border-border pt-4 text-sm">{SAME_MEANS}</p>
      </Popover>
    </div>
  );
}

/** How the times grow with the vectors, once two sizes have been measured. */
export function Growth({ runs }: { runs: readonly StressRun[] }) {
  const dim = runs[0]?.size.dim;
  // The newest of each size. Vectors of another length take another time, so they do not belong in the same table.
  const bySize = new Map<number, Finished[]>();
  for (const run of runs) {
    const finished = finishedIn(run);
    if (run.size.dim === dim && finished.length > 1 && !bySize.has(run.size.count)) bySize.set(run.size.count, finished);
  }
  const counts = [...bySize.keys()].sort((a, b) => a - b);
  if (counts.length < 2) return null;
  const at = (name: string, count: number) => bySize.get(count)?.find((step) => calledFor(step.kind, step.settings) === name)?.benchmark;
  const [least, most] = [counts[0], counts[counts.length - 1]];
  // By name, as in the table of one test: two of someone's own that are made of different parts are two indexes.
  const rows = EVERY_RECIPE.flatMap(({ kind }) => {
    const names = counts.flatMap((count) => bySize.get(count)!.filter((step) => step.kind === kind).map((step) => calledFor(kind, step.settings)));
    return [...new Set(names)].map((name) => {
      const [before, after] = [least, most].map((count) => at(name, count)?.time.median);
      return { kind, name, ratio: before === undefined || after === undefined ? null : aboutTheSame(before, after) ? 1 : after / before };
    });
  });
  const others = rows.flatMap(({ kind, name, ratio }) => (kind === "flat" || ratio === null ? [] : [{ name, ratio }]));
  const sentence = growth(most / least, { exact: rows.find(({ kind }) => kind === "flat")?.ratio ?? undefined, others });
  return (
    <div className="mt-10 border-t border-border pt-8">
      <h3 className="font-display text-[1.375rem] leading-tight">Time per question with more vectors</h3>
      {sentence && <p className="mt-2 max-w-[60ch]">{sentence}</p>}
      <p className="mb-3 mt-2 max-w-[68ch] text-sm text-fg-muted">
        Your tests so far on made-up vectors of {formatNumber(dim)} numbers. Under each time is the share of the true nearest that was found, and under each name how much longer
        {" "}{formatNumber(most)} vectors took than {formatNumber(least)}.
      </p>
      <DataTable
        caption="Time per question by number of made-up vectors" minWidth="20rem" pinFirst
        head={["Index", ...counts.map((count) => ({ label: formatNumber(count), right: true }))]}
      >
        {rows.map(({ kind, name, ratio }) => (
          <tr key={name}>
            <td>
              <IndexTag kind={kind} name={name} term={null} />
              {ratio !== null && <span className="block ps-6 text-sm text-fg-muted">{asLong(ratio)}</span>}
            </td>
            {counts.map((count) => {
              const benchmark = at(name, count);
              return (
                <td key={count} className={NUMBER}>
                  {benchmark
                    ? <>{formatTime(benchmark.time.median)} <span className="block text-sm text-fg-muted">{formatShare(benchmark.recall)}</span></>
                    : <span className="whitespace-normal text-fg-muted">not measured</span>}
                </td>
              );
            })}
          </tr>
        ))}
      </DataTable>
    </div>
  );
}
