import { CloseIcon } from "@/components/ui/icons";
import { RefMark } from "@/components/ui/Reference";
import type { RetrievalResult } from "@/lib/api";
import type { ExampleDocument } from "@/lib/example/types";
import { foundBy, withMark } from "@/lib/utils/evidence";
import { restsOn, type Answered } from "./answered";

/** A source of the answer, opened at the foot of the card by the card's own columns: what it is, all of its passage with the sentence the answer rests on marked, and how it was found. */
export function Passage({ n, source, asked, cited, document, onClose }: {
  n: number;
  source: RetrievalResult;
  asked: Answered;
  /** Whether the answer names it. Only then is a sentence of it marked. */
  cited: boolean;
  document: ExampleDocument | undefined;
  onClose: () => void;
}) {
  const { text, before, found } = withMark(source, cited ? restsOn(asked) : undefined);
  return (
    <article id={`passage-${n}`} aria-label={`Passage ${n}`} className="rise mt-6 grid scroll-my-6 gap-y-4 border-t border-border pt-6 min-[56.3125rem]:grid-cols-[14.25rem_minmax(0,1fr)] xl:grid-cols-[14.25rem_minmax(0,1fr)_21.125rem]">
      <div className="flex min-w-0 items-start gap-2.5 min-[56.3125rem]:pr-7">
        <span className="-ms-[3px] mt-[0.0625rem]"><RefMark n={n} uncited={!cited} /></span>
        <p className="min-w-0 text-sm leading-[1.4] text-fg-muted">
          <cite className="block font-display text-[1.0625rem] italic leading-[1.35] text-fg">{document?.title}</cite>
          {document?.author}, {document?.year}
          <br />passage {(source.chunk_index ?? 0) + 1}
        </p>
      </div>
      {/* The dots hold on to the word beside them, or they could stand alone on a line. */}
      <p dir="auto" className="min-w-0 max-w-[68ch] whitespace-pre-line break-words leading-[1.65] min-[56.3125rem]:pl-7">
        {before && "…\u00a0"}{found ? <>{found.before}<mark className="marked">{found.marked}</mark>{found.after}</> : text}
      </p>
      <div className="flex items-start justify-between gap-x-6 text-sm text-fg-muted min-[56.3125rem]:pl-7 max-xl:min-[56.3125rem]:col-start-2">
        <p className="min-w-0 pt-[0.1875rem] leading-normal">{!cited && "The answer does not cite this one. "}{foundBy(source)}.</p>
        <button type="button" onClick={onClose} className="-me-2 -mt-2.5 inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded px-2 font-semibold text-fg hover:text-accent-text"><CloseIcon />Close</button>
      </div>
    </article>
  );
}
