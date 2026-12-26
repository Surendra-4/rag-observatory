import * as React from "react";
import { Note } from "@/components/ui/Note";
import type { WholeRun } from "@/lib/api/evaluate";
import { rowsOf } from "@/lib/evaluate/order";
import { formatNumber, plural } from "@/lib/utils/format";

/** The marks that no passage of the pipeline holds whole. It is a finding about the cut, and not about the search. */
export function CutApart({ run }: { run: Pick<WholeRun, "questions" | "results"> }) {
  const rows = rowsOf(run).filter(({ result }) => result.problem === null);
  const marks = rows.reduce((sum, { question }) => sum + question.marks.length, 0);
  const apart = rows.flatMap(({ question, result }) => result.cut_apart.flatMap((n) => (question.marks[n] ? [{ question: question.question, mark: question.marks[n] }] : [])));
  if (!apart.length) return null;
  return (
    <Note title={`${formatNumber(apart.length)} of ${plural(marks, "mark")} ${apart.length === 1 ? "was" : "were"} cut apart`} className="mt-8 [&>div]:max-w-[68ch]">
      <p>No passage of this pipeline holds {apart.length === 1 ? "it" : "them"} whole, so no search could find {apart.length === 1 ? "it" : "them"} in one piece. {apart.length === 1 ? "It counts" : "They count"} as not found. That says something about how the files were cut, and nothing about the search.</p>
      <ul className="mt-3 space-y-2.5 text-fg">
        {apart.map(({ question, mark }, i) => (
          <li key={i} className="text-[0.9375rem]">
            <p dir="auto" className="break-words">“{mark.quote}”</p>
            <p className="text-sm text-fg-muted">For <cite className="font-display text-[0.9375rem] italic"><bdi>{question}</bdi></cite></p>
          </li>
        ))}
      </ul>
    </Note>
  );
}
