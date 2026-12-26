import * as React from "react";
import { FileName } from "@/components/files/FileName";
import type { Mark, QuestionResult, TestQuestion } from "@/lib/api/evaluate";
import { fateOf, type Fate } from "@/lib/evaluate/marks";
import { cn } from "@/lib/utils/cn";
import { formatPlace } from "@/lib/utils/format";

export const DEGREES: Readonly<Record<number, string>> = { 3: "Answers it", 2: "Helps", 1: "Touches it" };

/** What became of a mark, in words. `k`: how many passages from the top count. */
function said(fate: Fate, k: number): { words: string; found: boolean } {
  switch (fate.was) {
    case "found": return { found: fate.place <= k, words: `${formatPlace(fate.place)} place${fate.place > k ? `, below the first ${k}` : ""}${fate.sent ? ", and sent" : ""}` };
    case "sent": return { found: false, words: "Not found, but sent with a passage that was" };
    case "not_found": return { found: false, words: "Not found" };
    case "cut_apart": return { found: false, words: "Cut apart" };
    case "gone": return { found: false, words: "No longer in the file" };
  }
}

/** The marks of a question: the quoted words, the file, how much they help, and where they were found. */
export function Marks({ question, result, k, nameOf }: { question: TestQuestion; result?: QuestionResult; k: number; nameOf: (mark: Mark) => string | null | undefined }) {
  if (!question.marks.length) return <p className="text-fg-muted">{question.not_in_files ? "You said that your files do not answer this one." : "No words are marked for this question."}</p>;
  return (
    <ul className="divide-y divide-border">
      {question.marks.map((mark, n) => {
        const became = result && said(fateOf(question, n, result), k);
        return (
          <li key={n} className="grid gap-x-8 gap-y-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <div className="min-w-0">
              <p dir="auto" className="max-w-[62ch] text-pretty break-words text-[0.9375rem] leading-relaxed"><mark className="box-decoration-clone rounded-[2px] px-[0.15em] py-[0.05em]">{mark.quote}</mark></p>
              <p className="mt-0.5 text-sm text-fg-muted"><cite className="font-display text-[0.9375rem] italic"><FileName name={nameOf(mark)} /></cite> · {DEGREES[mark.degree ?? 3]}</p>
            </div>
            {became && <p className={cn("text-[0.9375rem] leading-relaxed sm:text-end", became.found ? "font-semibold" : "text-fg-muted")}><span className="sr-only">Where it was found: </span>{became.words}</p>}
          </li>
        );
      })}
    </ul>
  );
}
