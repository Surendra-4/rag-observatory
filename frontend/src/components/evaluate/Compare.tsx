"use client";

import * as React from "react";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Waiting } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { evaluateApi } from "@/lib/api";
import type { ComparedMetric, RunEntry } from "@/lib/api/evaluate";
import { inWords, isClear, warningOf, whyNot } from "@/lib/evaluate/compare";
import { room } from "@/lib/evaluate/room";
import { difference, written } from "@/lib/evaluate/values";
import { wordsOf } from "@/lib/evaluate/words";
import { useLatest } from "@/lib/hooks/useLatest";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";
import { inALine, pipelineName } from "./Results";
import { RoomPart } from "./RoomPart";
import { useRoom } from "./useRoom";

const DESCRIPTION = "The same questions through two pipelines. For each metric: both averages, how far they lie apart, and how sure that is.";

export function Compare() {
  const { runs } = useRoom();
  const list = room.newestFirst();
  if (list.length < 2) return <RoomPart id="compare" description={DESCRIPTION}><p className="max-w-[60ch] text-pretty text-fg-muted">It takes two runs on the same test set. {list.length ? "You have one: choose another pipeline under “Run it” and measure again." : runs.answer ? "You have none yet." : ""}</p></RoomPart>;
  return <RoomPart id="compare" description={DESCRIPTION}><Two list={list} /></RoomPart>;
}

/** To begin with: the newest run that is done, and the one before it on the same test set. */
function firstPair(list: readonly RunEntry[]): [a: string, b: string] {
  const done = list.filter(({ state }) => state === "done");
  for (const b of done) {
    const a = done.find((one) => one.id !== b.id && one.test_set === b.test_set && one.made_at <= b.made_at);
    if (a) return [a.id, b.id];
  }
  return [list[1].id, list[0].id];
}

function Two({ list }: { list: readonly RunEntry[] }) {
  const own = React.useId();
  const [chosen, setChosen] = React.useState<{ a: string | null; b: string | null }>({ a: null, b: null });
  const [firstA, firstB] = firstPair(list);
  const of = (id: string | null, otherwise: string) => list.find((run) => run.id === id) ?? list.find((run) => run.id === otherwise)!;
  const [a, b] = [of(chosen.a, firstA), of(chosen.b, firstB)];
  const not = whyNot(a, b);
  const { answer, error, loading, retry } = useLatest(not ? null : { key: `${a.id} ${b.id}`, ask: (signal) => evaluateApi.compareRuns(a.id, b.id, signal) });
  const options = list.map((run) => ({ value: run.id, label: inALine(run) }));
  const warning = answer && warningOf(answer.warning, answer.questions);
  return (
    <>
      <div className="grid gap-x-10 gap-y-5 md:grid-cols-2">
        <Field label="Run A" htmlFor={`${own}-a`}><Select id={`${own}-a`} value={a.id} onChange={(e) => setChosen({ a: e.target.value, b: b.id })} options={options} /></Field>
        <Field label="Run B" htmlFor={`${own}-b`}><Select id={`${own}-b`} value={b.id} onChange={(e) => setChosen({ a: a.id, b: e.target.value })} options={options} /></Field>
      </div>
      <div aria-live="polite" className="mt-7">
        {not ? <Note title="These two cannot be compared">{not}</Note>
          : error ? <ErrorBox title="These two were not compared" error={error} onRetry={retry} className="max-w-[44rem]" />
            : loading || !answer ? <Waiting label="Comparing the two runs" /> : (
              <>
                {warning && <Note title={`${plural(answer.questions, "question")} in both`} className="mb-7">{warning}</Note>}
                {answer.metrics.length ? <Compared metrics={answer.metrics} a={a} b={b} questions={answer.questions} /> : <p className="text-fg-muted">No metric was measured in both.</p>}
              </>
            )}
      </div>
    </>
  );
}

const reachOf = ({ difference: apart, low, high }: ComparedMetric): number => Math.max(...[apart, low, high].map((value) => Math.abs(value ?? 0)));
const partOfOne = (id: string): boolean => ["share", "score"].includes(wordsOf(id).unit);

function Compared({ metrics, a, b, questions }: { metrics: readonly ComparedMetric[]; a: RunEntry; b: RunEntry; questions: number }) {
  // One scale for all that lies between 0 and 1, so that the same difference is as long in every line. A time, a count or a price has its own.
  const widest = Math.max(0, ...metrics.filter(({ id }) => partOfOne(id)).map(reachOf));
  const most = [0.1, 0.2, 0.5].find((end) => widest <= end) ?? 1;
  return (
    <figure aria-label={`Run A, ${pipelineName(a.pipeline_name)}, and run B, ${pipelineName(b.pipeline_name)}, on ${plural(questions, "question")}`}>
      <ul className="divide-y divide-border border-b border-t border-b-border border-t-accent">
        {metrics.map((metric) => <Line key={metric.id} metric={metric} k={b.k} most={partOfOne(metric.id) ? most : reachOf(metric) * 1.15 || 1} />)}
      </ul>
      <figcaption className="mt-4 max-w-[74ch] text-pretty font-display text-[1.0625rem] italic leading-normal text-fg-muted">
        The dot is the difference, B less A. The line around it is where the difference lies in the middle 95% of 10,000 draws of the questions. If it crosses the upright line at 0, there is no clear difference.
      </figcaption>
    </figure>
  );
}

function Line({ metric, k, most }: { metric: ComparedMetric; k: number; /** How large a difference is at the end of the line. */ most: number }) {
  const { id, a, b, low, high, better, worse, same } = metric;
  const { name, term, unit } = wordsOf(id);
  const clear = isClear(metric);
  const show = (value: number | null) => (value === null ? "none" : written(unit, value));
  return (
    <li className="grid gap-x-8 gap-y-2 py-4 lg:grid-cols-[14rem_9.5rem_minmax(0,1fr)_12rem] lg:items-center">
      <div className="min-w-0">
        <h3 className="text-[0.9375rem] leading-snug">{name}</h3>
        <p className="text-sm text-fg-muted">{term.replace("@K", `@${k}`)}</p>
      </div>
      <dl className="flex gap-6 text-[0.9375rem] tabular-nums lg:justify-between lg:gap-3">
        <div><dt className="text-sm text-fg-muted">A</dt><dd className="font-medium">{show(a)}</dd></div>
        <div className="lg:text-end"><dt className="text-sm text-fg-muted">B</dt><dd className="font-medium">{show(b)}</dd></div>
      </dl>
      <div className="min-w-0">
        <Interval metric={metric} most={most} />
        <p className={cn("text-[0.9375rem]", clear ? "font-semibold" : "text-fg-muted")}>{inWords(metric, unit)}</p>
        {metric.difference !== null && low !== null && high !== null && <p className="text-sm tabular-nums text-fg-muted">{difference(unit, metric.difference)}, between {difference(unit, low, { bare: true })} and {difference(unit, high, { bare: true })}</p>}
      </div>
      {/* What better means depends on the metric: of a time it is less. */}
      <p className="text-pretty text-sm leading-normal text-fg-muted lg:text-end">With B, {formatNumber(better)} {better === 1 ? "question" : "questions"} got better, {formatNumber(worse)} worse, and {formatNumber(same)} stayed.</p>
    </li>
  );
}

/** The difference with its interval, on a line with 0 in the middle. */
function Interval({ metric: { difference: apart, low, high }, most }: { metric: ComparedMetric; most: number }) {
  if (apart === null || low === null || high === null) return null;
  const at = (value: number) => `${50 + (50 * value) / most}%`;
  const clear = low > 0 || high < 0;
  return (
    <svg aria-hidden="true" className="mb-1 block h-6 w-full overflow-visible">
      <line x1="0" x2="100%" y1="50%" y2="50%" stroke="rgb(var(--border))" />
      <line x1="50%" x2="50%" y1="2" y2="22" stroke="rgb(var(--border-strong))" />
      <line x1={at(low)} x2={at(high)} y1="50%" y2="50%" stroke="rgb(var(--ink))" strokeWidth={2} />
      <line x1={at(low)} x2={at(low)} y1="8" y2="16" stroke="rgb(var(--ink))" strokeWidth={2} />
      <line x1={at(high)} x2={at(high)} y1="8" y2="16" stroke="rgb(var(--ink))" strokeWidth={2} />
      <circle cx={at(apart)} cy="50%" r={4.5} fill={clear ? "rgb(var(--accent))" : "rgb(var(--bg))"} stroke="rgb(var(--accent))" strokeWidth={2} />
    </svg>
  );
}
