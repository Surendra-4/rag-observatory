"use client";

import * as React from "react";
import { Held } from "@/components/ui/Arrow";
import { ChevronIcon } from "@/components/ui/icons";
import type { Mark, QuestionResult, WholeRun } from "@/lib/api/evaluate";
import { holds } from "@/lib/evaluate/marks";
import { whyNone, whyNoneInShort, type Row } from "@/lib/evaluate/order";
import { wordsOf } from "@/lib/evaluate/words";
import { cn } from "@/lib/utils/cn";
import { Answers } from "./Answers";
import { FoundPassages, keyOf } from "./FoundPassages";
import { Marks } from "./Marks";
import { Part } from "./Part";
import { Squares } from "./Squares";
import { ofOne } from "./WorkedExample";

/** The name of the file a mark is in, as far as a passage of the run shows it. */
const nameIn = (texts: WholeRun["texts"], result: QuestionResult) => (mark: Mark) =>
  [...result.found, ...result.sent].filter(({ doc_id }) => doc_id === mark.doc_id).map((one) => texts[keyOf(one)]?.document_name).find(Boolean) ?? null;

/** One question of a run: its first passages with the right ones filled, and its value. A press opens what was found, sent and answered. */
export function QuestionRow({ row, k, metric, metrics, texts, leftOut, fileName, defaultOpen = false, onOpen }: {
  row: Row;
  k: number;
  /** The one that the questions stand in the order of. */
  metric: string;
  /** All that were measured. */
  metrics: readonly string[];
  texts: WholeRun["texts"];
  /** The server left out the words of some passages, for there were too many. */
  leftOut?: boolean;
  /** The name of a file by its id, where the library knows it. */
  fileName?: (docId: string) => string | null | undefined;
  defaultOpen?: boolean;
  onOpen?: () => void;
}) {
  const { question, result } = row;
  const [open, setOpen] = React.useState(defaultOpen);
  const panel = React.useId();
  const value = result.problem === null ? result.scores[metric] : null;
  const drawn = question.marks.length > 0 && result.problem === null;
  const top = result.found.slice(0, k).map((passage, i) => ({ label: String(i + 1), on: question.marks.some((mark) => holds(passage, mark)) }));
  const inTexts = nameIn(texts, result);
  return (
    <li>
      <div className="relative grid grid-cols-[minmax(0,1fr)] items-start gap-x-4 gap-y-2 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto_5.5rem]">
        <h4 className="min-w-0 font-normal">
          <button
            type="button" aria-expanded={open} aria-controls={panel} onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}
            className="block w-full break-words text-start font-display text-[1.125rem] italic leading-snug after:absolute after:-inset-x-2 after:inset-y-0 after:rounded focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent [@media(hover:hover)]:hover:after:bg-accent/[0.05]"
          >
            <bdi dir="auto">{question.question}</bdi>
            {/* Next to the question: it says that the line opens. */}
            <Held><ChevronIcon className={cn("ms-1.5 inline-block align-[-0.15em] not-italic text-accent-text transition-transform duration-200", open && "rotate-180")} /></Held>
          </button>
        </h4>
        <span className="flex min-h-6 items-center max-sm:justify-between max-sm:gap-4 sm:contents">
          <span className="sm:pt-1">{drawn && <Squares small squares={top} are={`The first ${k} passages, a right one filled`} />}</span>
          <span className={cn("text-end text-[0.9375rem] leading-7 tabular-nums", value == null ? "text-fg-muted" : "font-semibold")}>
            <span className="sr-only">{wordsOf(metric).name}: </span>{value == null ? whyNoneInShort(metric, result) : ofOne(metric, value)}
          </span>
        </span>
      </div>
      <div id={panel} hidden={!open} className="pb-8 pt-1">
        {open && (result.problem !== null ? <p className="max-w-[60ch] text-pretty">This question could not be measured: {result.problem} It is in no average.</p> : (
          <div className="space-y-7">
            <Part title="The words you marked">
              <Marks question={question} result={result} k={k} nameOf={(mark) => fileName?.(mark.doc_id) ?? inTexts(mark)} />
            </Part>
            <Part title="The passages"><FoundPassages question={question} result={result} k={k} texts={texts} leftOut={leftOut} /></Part>
            <Answers question={question} result={result} />
            <Part title="Every metric for this question">
              <dl className="grid gap-x-10 sm:grid-cols-2">
                {metrics.map((id) => {
                  const one = result.scores[id];
                  return (
                    <div key={id} className="flex items-baseline justify-between gap-4 border-b border-border py-1.5 text-[0.9375rem]">
                      <dt className="min-w-0">{wordsOf(id).name}</dt>
                      <dd className={cn("text-end tabular-nums", one == null ? "min-w-0 text-pretty text-sm leading-6 text-fg-muted" : "shrink-0 font-medium")}>{one == null ? whyNone(id, result) : ofOne(id, one)}</dd>
                    </div>
                  );
                })}
              </dl>
            </Part>
          </div>
        ))}
      </div>
    </li>
  );
}
