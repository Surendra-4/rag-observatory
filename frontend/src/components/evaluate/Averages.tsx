"use client";

import * as React from "react";
import { Figure } from "@/components/ui/Figure";
import type { WholeRun } from "@/lib/api/evaluate";
import { IN_ORDER, wordsOf } from "@/lib/evaluate/words";
import { spread, written } from "@/lib/evaluate/values";
import { firstPlaces } from "@/lib/evaluate/worked";
import { cn } from "@/lib/utils/cn";
import { formatPlace, plural } from "@/lib/utils/format";

/** The metrics that a run has, in the order of the room. */
export const measuredIn = ({ entry, results }: Pick<WholeRun, "entry" | "results">): string[] => {
  const there = new Set([...entry.metrics, ...Object.keys(entry.averages), ...results.flatMap(({ scores }) => Object.keys(scores))]);
  return [...IN_ORDER.filter((id) => there.has(id)), ...[...there].filter((id) => !IN_ORDER.includes(id))];
};

/**
 * Each metric of a run over its questions: the server's averages. What lies between 0 and 1 is drawn as a bar of the whole width,
 * so that the same share is as long in every run. The one that the questions below are in the order of is coral, and a press on
 * another one changes that.
 */
export function Averages({ run, about, onAbout, caption }: { run: Pick<WholeRun, "entry" | "results">; about: string; onAbout: (id: string) => void; caption: React.ReactNode }) {
  const { entry, results } = run;
  const metrics = measuredIn(run);
  const valuesOf = (id: string) => results.flatMap(({ scores, problem }) => (problem === null && scores[id] != null ? [scores[id]] : []));
  /** Some questions have a value, and others do not. */
  const fewer = (values: readonly number[]) => values.length > 0 && values.length < results.length;
  /** How many questions the first such metric is the average of. */
  const partial = metrics.map((id) => valuesOf(id)).find(fewer)?.length ?? null;
  const places = metrics.includes("mrr") ? firstPlaces(results) : [];
  return (
    <Figure caption={caption}>
      <ul className="divide-y divide-border border-b border-t border-b-border border-t-accent">
        {metrics.map((id) => {
          const { name, term, unit } = wordsOf(id);
          const value = entry.averages[id] ?? null;
          const values = valuesOf(id);
          const lit = id === about;
          const partOfOne = unit === "share" || unit === "score";
          const times = unit === "time" ? spread(values) : null;
          return (
            <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 py-2 sm:grid-cols-[17rem_minmax(0,1fr)_5.5rem]">
              <button
                type="button" aria-pressed={lit} onClick={() => onAbout(id)}
                className="group relative min-w-0 py-0.5 text-start text-[0.9375rem] leading-snug before:absolute before:-inset-y-2 before:inset-x-0"
              >
                <span className={cn("font-medium underline decoration-accent/50 decoration-1 underline-offset-4 group-hover:decoration-accent group-hover:decoration-2", lit && "font-semibold text-accent-text")}>{name}</span>{" "}
                <span className="text-sm text-fg-muted">{term.replace("@K", `@${entry.k}`)}</span>
              </button>
              <span className={cn("text-end text-[0.9375rem] font-medium tabular-nums sm:order-last", lit && "font-semibold text-accent-text", value === null && "font-normal text-fg-muted")}>
                {value === null ? "none" : written(unit, value)}
                {fewer(values) && <span className="block text-[0.8125rem] font-normal leading-tight text-fg-muted"><span className="sr-only">, over </span>{values.length} of {results.length}</span>}
              </span>
              <span className="min-w-0 max-sm:col-span-2 max-sm:mt-1">
                {partOfOne && value !== null && (
                  <span aria-hidden="true" className="block h-2.5 border-s border-border-strong">
                    <span className={cn("block h-full forced-colors:bg-[CanvasText]", lit ? "bg-accent" : "bg-ink")} style={{ width: value > 0 ? `max(${Math.min(1, value) * 100}%, 2px)` : 0 }} />
                  </span>
                )}
                {times && values.length > 1 && <span className="text-sm text-fg-muted">The middle one {written(unit, times.middle)}, the slowest {written(unit, times.slowest)}</span>}
                {value === null && <span className="text-sm text-fg-muted">{entry.state === "done" ? "It says nothing about any of these questions." : "No question has a value yet."}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {partial && <p className="mt-3 max-w-[74ch] text-pretty text-[0.9375rem] text-fg-muted">Under a value, “{partial} of {results.length}” says how many questions it is the average of. The metric says nothing about the others, which is not the same as 0.</p>}
      {places.length > 0 && (
        <p className="mt-3 max-w-[74ch] text-pretty text-[0.9375rem] text-fg-muted">
          The first right passage stood {places.map(([place, n], i) => `${i ? (i === places.length - 1 ? " and " : ", ") : ""}${place === null ? "nowhere" : `in ${formatPlace(place)} place`} for ${plural(n, "question")}`).join("")}.
        </p>
      )}
    </Figure>
  );
}
