"use client";

import * as React from "react";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Waiting } from "@/components/ui/Section";
import type { DocumentInNumbers, DocumentPassage } from "@/lib/api/study";
import type { DocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { carriedOver, lengthOf } from "./cuts";
import { HowMany } from "./HowMany";
import { forReading } from "./lineBreaks";
import { readingOf } from "./origin";
import { LINE } from "./Sides";

/** How many are shown until someone asks for all: enough to see where one ends and the next begins. */
const FIRST = 2;

/**
 * The passages of a file, whole and in order. They scroll with the page, so there are only a few until `all` are wanted: the
 * `chosen` one and what comes after it.
 */
export function Passages({ doc, read, drawn, chosen, all, onAll, folds, asStored, part }: {
  doc: DocumentInNumbers;
  read: DocumentPassages;
  /** Those of the strip above, from the first one on: further ahead than what the list has read. */
  drawn: readonly DocumentPassage[];
  chosen: number;
  all: boolean;
  onAll: (all: boolean) => void;
  /** They have line breaks that come from the width of a page. */
  folds: boolean;
  asStored: boolean;
  /** What the list is in, the strip included. */
  part: React.RefObject<HTMLElement | null>;
}) {
  const { passages, loading, error, more, loadMore, endRef } = read;
  const total = read.total ?? doc.passages;
  // One more needs no button.
  const some = total > FIRST + 1;
  const from = some && !all ? Math.min(chosen, Math.max(0, drawn.length - FIRST)) : 0;
  const shown = some && !all ? drawn.slice(from, from + FIRST) : passages;
  return (
    <>
      {shown.length > 0 && (
        <ol aria-label="The passages of this file" className="divide-y divide-border border-y border-border" style={{ "--numbers": `${formatNumber(doc.passages).length + 1.5}ch` } as React.CSSProperties}>
          {shown.map((p, i) => <Passage key={p.chunk_id} doc={doc} passage={p} before={drawn[from + i - 1] ?? passages[from + i - 1]} chosen={total > 1 && from + i === chosen} asStored={asStored} />)}
        </ol>
      )}
      {(all || !passages.length) && (error ? <ErrorBox title="The passages did not load" error={error} onRetry={loadMore} className="my-4" /> : loading && <div className={cn("py-5", !passages.length && "min-h-[60dvh]")}><Waiting label="Loading the passages" /></div>)}
      {all && more && <div ref={endRef} aria-hidden="true" />}
      {some && passages.length > 0 && <HowMany shown={shown.length} total={total} all={all} onAll={onAll} part={part} />}
      {(passages.length > 1 || folds) && (
        <div className={cn("mt-3 space-y-1 text-sm text-fg-muted", LINE)}>
          {passages.length > 1 && <p>Gray text is repeated from the passage before, so that what follows a cut keeps some of what came before it.</p>}
          {folds && !asStored && <p>Line breaks that come from the width of the page are left out. “As stored” shows them.</p>}
        </div>
      )}
    </>
  );
}

const Passage = React.memo(function Passage({ doc, passage, before, chosen, asStored }: {
  doc: DocumentInNumbers;
  passage: DocumentPassage;
  before: DocumentPassage | undefined;
  chosen: boolean;
  asStored: boolean;
}) {
  const { chunk_index, page_number, text } = passage;
  const carried = carriedOver(passage, before, doc.cut.overlap);
  const [repeated, own] = asStored ? [text.slice(0, carried), text.slice(carried)] : forReading(text, doc.format, carried);
  return (
    // The number has a column of its own only where that leaves the text enough room.
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 py-5 sm:grid-cols-[var(--numbers)_minmax(0,1fr)] sm:gap-x-3">
      <p className="text-[0.8125rem] font-semibold tabular-nums leading-6">
        <span className="sr-only">Passage </span>
        <span className={cn("inline-block min-w-5 rounded-[0.3125rem] text-center leading-5", chosen ? "bg-accent px-1 text-accent-fg" : "text-fg-muted")}>{formatNumber(chunk_index + 1)}</span>
      </p>
      <p className="text-sm leading-6 text-fg-muted first-letter:uppercase">
        {page_number !== null && `${readingOf(doc.format).page?.name ?? "Page"} ${formatNumber(page_number)}, `}{lengthOf(passage)}
      </p>
      <p dir="auto" className={cn("min-w-0 break-words text-[1.0625rem] leading-7 max-sm:col-span-2 sm:col-start-2", asStored ? "whitespace-pre-wrap" : "whitespace-pre-line")}>
        {repeated && (
          <span className="text-fg-muted">
            {/* With a direction of its own, or it would decide the one of the passage. */}
            <span dir="ltr" className="sr-only">Repeated from the passage before: </span>
            {repeated}
            <span dir="ltr" className="sr-only"> New from here: </span>
          </span>
        )}
        {own}
      </p>
    </li>
  );
});
