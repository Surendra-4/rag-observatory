"use client";

import * as React from "react";
import { FileName } from "@/components/files/FileName";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { QuestionResult, Stretch, TestQuestion, WholeRun } from "@/lib/api/evaluate";
import { holds, lit } from "@/lib/evaluate/marks";
import { tidy } from "@/lib/evaluate/sentences";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";

type Texts = WholeRun["texts"];
export const keyOf = ({ doc_id, start, end }: Stretch): string => `${doc_id}:${start}:${end}`;

/** The most of a passage without a mark that is shown before someone asks for all of it. */
const SOME = 150;

/**
 * What the search found and what the chat model got, each as a list of passages with the marked words lit. The two differ where a
 * pipeline sends fewer, sends them in another order, or sends a larger piece in place of what it found.
 */
export function FoundPassages({ question, result, k, texts, leftOut = false }: { question: TestQuestion; result: QuestionResult; k: number; texts: Texts; leftOut?: boolean }) {
  const [which, setWhich] = React.useState<"found" | "sent">("found");
  const [whole, setWhole] = React.useState(false);
  const list = which === "sent" ? result.sent : result.found;
  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <SegmentedControl
          label="Which passages" value={which} onChange={setWhich}
          options={[{ value: "found", label: `Found: ${formatNumber(result.found.length)}` }, { value: "sent", label: `Sent on: ${formatNumber(result.sent.length)}` }]}
        />
        {list.length > 0 && <button type="button" aria-pressed={whole} onClick={() => setWhole(!whole)} className="link relative text-[0.9375rem] before:absolute before:-inset-x-2 before:-inset-y-3">{whole ? "Shorten them" : "Show them whole"}</button>}
      </div>
      {list.length ? (
        <ol aria-label={which === "sent" ? "The passages that were sent, in the order of the prompt" : "The passages that were found, the best first"} className="divide-y divide-border border-y border-border">
          {list.map((passage, i) => (
            <React.Fragment key={`${keyOf(passage)} ${i}`}>
              {which === "found" && i === k && list.length > k && <li className="py-1.5 text-sm text-fg-muted">From here on they do not count: the first {k} do.</li>}
              <Passage n={i + 1} passage={passage} question={question} text={texts[keyOf(passage)]} leftOut={leftOut} whole={whole} counts={which === "sent" || i < k} />
            </React.Fragment>
          ))}
        </ol>
      ) : <p className="border-y border-border py-3 text-fg-muted">{which === "sent" ? "Nothing was sent to the chat model." : "The search found nothing."}</p>}
    </div>
  );
}

function Passage({ n, passage, question, text, leftOut, whole, counts }: { n: number; passage: Stretch; question: TestQuestion; text: Texts[string] | undefined; leftOut: boolean; whole: boolean; counts: boolean }) {
  const right = question.marks.some((mark) => holds(passage, mark));
  const parts = text?.text ? lit(text.text, passage, question.marks) : null;
  const marked = parts?.some(({ mark }) => mark !== null) ?? false;
  return (
    <li className="py-3">
      <div className="flex items-baseline gap-x-2.5">
        <span className={cn("grid h-[1.125rem] min-w-[1.125rem] shrink-0 self-center place-items-center rounded-[5px] border px-0.5 text-[0.71875rem] font-semibold leading-none tabular-nums", right && counts ? "border-transparent bg-accent text-accent-fg" : right ? "border-accent text-accent-text" : "border-border-strong text-fg-muted")}>{n}</span>
        <cite className={cn("min-w-0 flex-1 break-words font-display text-base italic leading-6", !right && "text-fg-muted")}><FileName name={text?.document_name} /></cite>
        <span className="shrink-0 text-end text-sm leading-5 tabular-nums text-fg-muted">
          {right && <span className="font-semibold text-fg">Right<span className="max-sm:sr-only">: it holds a mark</span>{" · "}</span>}
          {passage.page != null && `page ${formatNumber(passage.page)}, `}{plural(passage.chars, "character")}
        </span>
      </div>
      {parts ? (
        <p dir="auto" className={cn("mt-1 max-w-[68ch] whitespace-pre-line text-pretty break-words ps-7 text-[0.9375rem] leading-relaxed", !marked && "text-fg-muted")}>
          {marked || whole ? parts.map((part, i) => (part.mark === null ? part.text
            : part.whole ? <mark key={i} className="marked">{part.text}</mark>
              : <span key={i} className="underline decoration-accent decoration-dotted decoration-1 underline-offset-4" title="A part of a mark: the cut went through it">{part.text}</span>)) : shortened(text!.text!)}
        </p>
      ) : <p className="mt-1 ps-7 text-[0.9375rem] text-fg-muted">{text ? "The file is gone, and its words with it." : leftOut ? "Its words are not shown: this run has more of them than the server sends at once." : "Its words come when the run is read again."}</p>}
    </li>
  );
}

const shortened = (text: string) => { const plain = tidy(text); return plain.length > SOME ? `${plain.slice(0, SOME).replace(/\s+\S*$/, "")} …` : plain; };
