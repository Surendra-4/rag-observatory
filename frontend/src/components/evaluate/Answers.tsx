import * as React from "react";
import type { Claim, QuestionResult, TestQuestion } from "@/lib/api/evaluate";
import { cn } from "@/lib/utils/cn";
import { modelName } from "@/lib/utils/format";
import { Part } from "./Part";

/** The answer that was given beside the right one, and what the judge made of both. Nothing where no answer was written. */
export function Answers({ question, result }: { question: TestQuestion; result: QuestionResult }) {
  const { answer, declined, verdict, no_answer, no_verdict } = result;
  if (answer === null) return no_answer && <Part title="The answer"><p className="max-w-[60ch] text-pretty">No answer was written. {no_answer}</p></Part>;
  return (
    <Part title="The answer">
      <div className={cn("grid gap-x-10 gap-y-5", !!question.answer && "md:grid-cols-2")}>
        <Text title="Given" text={answer} aside={declined ? "It says that the files do not have the answer." : verdict?.declines ? "The judge reads it as saying that the files do not have the answer." : undefined} />
        {question.answer && <Text title="Yours" text={question.answer} />}
      </div>
      {no_verdict && <p className="mt-4 max-w-[60ch] text-pretty">It was not judged. {no_verdict}</p>}
      {verdict && (
        <>
          <div className="mt-6 grid gap-x-10 gap-y-5 md:grid-cols-2">
            <Statements cited title="What the given answer says" claims={verdict.claims} both="also in yours" />
            {verdict.right_claims.length > 0 && <Statements title="What yours says" claims={verdict.right_claims} both="also in the given one" />}
          </div>
          <p className="mt-4 text-sm text-fg-muted">Judged by {modelName(verdict.model)} on {verdict.day}, with version {verdict.prompt} of the instructions. Another judge is another scale.</p>
        </>
      )}
    </Part>
  );
}

const Text = ({ title, text, aside }: { title: string; text: string; aside?: string }) => (
  <div className="min-w-0">
    <p className="mb-1 text-sm font-semibold">{title}</p>
    <p dir="auto" className="whitespace-pre-line text-pretty break-words leading-relaxed">{text}</p>
    {aside && <p className="mt-1 text-sm text-fg-muted">{aside}</p>}
  </div>
);

/** The statements that the judge split an answer into, each with the passages that support it. */
function Statements({ title, claims, both, cited = false }: { title: string; claims: readonly Claim[]; both: string; /** With what the answer cites for each. */ cited?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="mb-1 text-sm font-semibold">{title}</p>
      {claims.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {claims.map(({ text, passages, in_both, cites, together }, i) => (
            <li key={i} className="py-2 text-[0.9375rem]">
              <p dir="auto" className="break-words">{text}</p>
              <p className="text-sm text-fg-muted">
                {passages.length ? `Supported by ${passages.length === 1 ? "passage" : "passages"} ${passages.join(", ")} of those sent${together ? ", but only together" : ""}` : "No passage supports it"}{in_both ? `, ${both}` : ""}{cited && (cites.length ? `. Cited for it: ${cites.join(", ")}` : ". Nothing is cited for it")}
              </p>
            </li>
          ))}
        </ul>
      ) : <p className="text-[0.9375rem] text-fg-muted">No statement.</p>}
    </div>
  );
}
