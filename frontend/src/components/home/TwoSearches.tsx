import { Cited } from "@/components/ask/steps/passages";
import { TermPill } from "@/components/ui/Term";
import { STEPS } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { formatPlace } from "@/lib/utils/format";
import type { Answered } from "./answered";
import { Quoted } from "./Quoted";

/** How many of each list are quoted. */
const FIRST = 3;

/** What the two searches put first, side by side and in the passages' own words, so that it shows what each of them went by. */
export function TwoSearches({ asked }: { asked: Answered }) {
  const { meaning_search, word_search, sent_on } = asked.steps;
  const meaning = { step: STEPS.meaning_search, by: "by meaning", found: meaning_search.lists[0].passages };
  const words = { step: STEPS.word_search, by: "by words", found: word_search.lists[0].passages };
  return (
    <div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))] gap-x-8 gap-y-7">
        {[{ ...meaning, other: words }, { ...words, other: meaning }].map(({ step, found, other }) => (
          <div key={step.name}>
            <p className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">{step.name}<TermPill {...termOf(step.term)} name={step.name} /></p>
            <ol aria-label={`First in ${step.name.toLowerCase()}`} className="space-y-3.5">
              {found.slice(0, FIRST).map(({ chunk_id, rank }) => {
                const cited = sent_on.passages.find((kept) => kept.chunk_id === chunk_id)?.rank;
                const there = other.found.find((passage) => passage.chunk_id === chunk_id)?.rank;
                return (
                  <li key={chunk_id} className="grid grid-cols-[1.25rem_minmax(0,1fr)]">
                    <span className="text-sm font-semibold leading-6 tabular-nums"><span className="sr-only">Place </span>{rank}</span>
                    <Quoted asked={asked} id={chunk_id}>
                      {cited && <Cited n={cited} />}
                      {there && <span className="text-sm text-fg-muted">{formatPlace(there)} {other.by} too</span>}
                    </Quoted>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
      <p className="mt-4 text-sm text-fg-muted">
        The first {FIRST} of each. <b className="font-bold text-fg">Bold</b>: a word of the question. <mark className="marked">Marked</mark>: what the answer rests on.
      </p>
    </div>
  );
}
