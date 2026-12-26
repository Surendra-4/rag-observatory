"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import type { WholeRun } from "@/lib/api/evaluate";
import { firstOrder, inOrder, rowsOf } from "@/lib/evaluate/order";
import { metricOf, wordsOf } from "@/lib/evaluate/words";
import { plural } from "@/lib/utils/format";
import { Averages, measuredIn } from "./Averages";
import { CutApart } from "./CutApart";
import { QuestionRow } from "./QuestionRow";

/** How many questions are shown until someone asks for all. */
const FIRST = 10;

/** A run as it is read: the averages, the marks that were cut apart, and the questions one by one, those to look at first on top. */
export function RunView({ run, caption, fileName, onOpen }: {
  run: Pick<WholeRun, "entry" | "questions" | "results" | "texts" | "texts_left_out">;
  caption: React.ReactNode;
  fileName?: (docId: string) => string | null | undefined;
  /** A question was opened, and its passages are about to be read. */
  onOpen?: () => void;
}) {
  const metrics = measuredIn(run);
  const [chosen, setChosen] = React.useState<string | null>(null);
  const [all, setAll] = React.useState(false);
  const metric = chosen !== null && metrics.includes(chosen) ? chosen : firstOrder(metrics);
  const rows = inOrder(rowsOf(run), metric);
  const shown = all || rows.length <= FIRST + 1 ? rows : rows.slice(0, FIRST);
  const highest = metricOf(metric)?.more_is_better === false;
  const title = React.useId();
  return (
    <>
      <Averages run={run} about={metric} onAbout={setChosen} caption={caption} />
      <CutApart run={run} />
      <div className="mt-10">
        <h3 id={title} className="font-display text-[1.375rem] font-normal leading-tight">Question by question</h3>
        <p aria-live="polite" className="mt-1 max-w-[60ch] text-pretty text-fg-muted">The {highest ? "highest" : "lowest"} “{wordsOf(metric).name}” first. Press another metric above to put them in its order, or a question to open it.</p>
        <ul aria-labelledby={title} className="mt-4 divide-y divide-border border-b border-t border-b-border border-t-accent">
          {shown.map((row) => <QuestionRow key={row.question.id} row={row} k={run.entry.k} metric={metric} metrics={metrics} texts={run.texts} leftOut={run.texts_left_out > 0} fileName={fileName} onOpen={onOpen} />)}
        </ul>
        {shown.length < rows.length && <Button variant="secondary" size="sm" className="mt-4" onClick={() => setAll(true)}>Show all {plural(rows.length, "question")}</Button>}
      </div>
    </>
  );
}
