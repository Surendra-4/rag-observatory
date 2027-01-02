import Link from "next/link";
import { THREAD } from "@/components/ask/steps/making";
import { Held } from "@/components/ui/Arrow";
import { ChevronIcon } from "@/components/ui/icons";
import { Numeral } from "@/components/ui/Numeral";
import type { ExampleDocument } from "@/lib/example/types";
import { STEPS } from "@/lib/learn/steps";
import { learnHref, termOf } from "@/lib/learn/terms";
import { withMark } from "@/lib/utils/evidence";
import { restsOn, withTitles, type Answered } from "./answered";
import { About, Remark, resultsOf } from "./told";

/**
 * The steps behind the answer that the page comes with, as text: what each does, what came of it, and the passages that were
 * sent on. The page is served with this, so that they are there for whoever runs no scripts, a crawler or a person. It looks like the thread as it is while all of its steps are closed, which takes
 * its place when someone opens it (`Example`). Where no script can open them, they lie open (`.opens` in globals.css).
 */
export function ServedSteps({ asked, documents }: { asked: Answered; documents: readonly ExampleDocument[] }) {
  const told = withTitles(asked, documents);
  const results = resultsOf(told);
  return (
    <div className="thread">
      {/* The room of "Open every step". */}
      <div className="h-11 [@media(scripting:none)]:hidden" />
      <ol aria-label="How this answer was made" className="thread-steps">
        {THREAD.map((id, i) => (
          <li key={id} className="thread-step">
            <Numeral n={i + 1} className="thread-node" />
            <div className="min-w-0">
              <div className="thread-head">
                <div className="thread-line self-start">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <h3 className="min-w-0 break-words font-semibold leading-6">{STEPS[id].name}<Held><ChevronIcon className="ms-1.5 inline-block align-[-0.2em] text-accent-text [@media(scripting:none)]:hidden" /></Held></h3>
                    <Term id={id} />
                  </div>
                  <p className="thread-result">{results[id]}</p>
                </div>
              </div>
              <div hidden className="opens space-y-5 pb-7 pt-0.5">
                <About id={id} />
                {id === "merge" && <Remark asked={asked} />}
                {id === "sent_on" && <Passages asked={told} documents={documents} />}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The usual term of a step, which leads to where it is explained. None where it only repeats the name, as in the thread. */
function Term({ id }: { id: (typeof THREAD)[number] }) {
  const { term } = termOf(STEPS[id].term);
  if (STEPS[id].name.toLowerCase().endsWith(term.toLowerCase())) return null;
  return <Link href={learnHref(STEPS[id].term)} className="inline-block text-sm font-medium leading-tight text-fg-muted underline decoration-dotted decoration-1 underline-offset-4 hover:text-accent-text">{term}</Link>;
}

/** Each passage that was sent on, whole, with the sentence that the answer rests on marked, as `Passage` shows it on the card. */
function Passages({ asked, documents }: { asked: Answered; documents: readonly ExampleDocument[] }) {
  const { passages, sent_on } = asked.steps;
  return (
    <ol className="max-w-[68ch] space-y-5">
      {sent_on.passages.map(({ chunk_id, rank }) => {
        const passage = passages[chunk_id];
        const from = documents.find(({ doc_id }) => doc_id === passage.doc_id);
        const { text, before, found } = withMark(passage, asked.citations.some((citation) => citation.chunk_id === chunk_id) ? restsOn(asked) : undefined);
        return (
          <li key={chunk_id}>
            <p className="text-sm text-fg-muted">{rank}. <cite className="font-display text-[1.0625rem] italic text-fg">{from?.title}</cite>, {from?.author}, {from?.year}, passage {(passage.chunk_index ?? 0) + 1}</p>
            <blockquote className="mt-1 whitespace-pre-line break-words leading-[1.65]">
              {before && "…\u00a0"}{found ? <>{found.before}<mark>{found.marked}</mark>{found.after}</> : text}
            </blockquote>
          </li>
        );
      })}
    </ol>
  );
}
