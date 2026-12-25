import * as React from "react";
import { FileName } from "@/components/files/FileName";
import { withMark } from "@/lib/utils/evidence";
import { restsOn, type Answered } from "./answered";
import { quoteOf, sharedWords } from "./quote";

/**
 * A passage by the name of its file, and the line or two of it that matter to the question: the sentence that its card
 * has marked, whole, or else where most words of the question come together. `children` stand beside the name.
 */
export function Quoted({ asked, id, children }: { asked: Answered; id: string; children?: React.ReactNode }) {
  const { question, citations, steps } = asked;
  const passage = steps.passages[id];
  const { text, before: midway, found } = withMark(passage, citations.some(({ chunk_id }) => chunk_id === id) ? restsOn(asked) : undefined);
  const { said, before, after } = found ? { said: found.marked, before: !!found.before, after: !!found.after } : quoteOf(text, question);
  return (
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-x-2 leading-6"><span className="min-w-0 font-display text-[1.0625rem] italic"><FileName name={passage.document_name} /></span>{children}</p>
      <p dir="auto" className="mt-0.5 whitespace-pre-line break-words text-[0.9375rem] leading-snug text-fg-muted">
        {(midway || before) && "…\u00a0"}
        {found ? <mark className="marked"><Bold question={question} text={said} /></mark> : <Bold question={question} text={said} className="text-fg" />}
        {after && "\u00a0…"}
      </p>
    </div>
  );
}

/** A text with the words of the question in bold. */
function Bold({ question, text, className }: { question: string; text: string; className?: string }) {
  const words = sharedWords(question, text);
  return (
    <>
      {words.map(({ start, end }, i) => <React.Fragment key={start}>{text.slice(words[i - 1]?.end ?? 0, start)}<b className={className}>{text.slice(start, end)}</b></React.Fragment>)}
      {text.slice(words.at(-1)?.end ?? 0)}
    </>
  );
}
