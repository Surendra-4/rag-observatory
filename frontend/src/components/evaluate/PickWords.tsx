"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { moveTo } from "@/components/ui/keys";
import { Waiting } from "@/components/ui/Section";
import { newIn, sentencesOf, tidy } from "@/lib/evaluate/sentences";
import { useDocumentPassages } from "@/lib/hooks/useDocumentPassages";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";

/**
 * A file to mark words in. A press on a sentence marks all of it, and words that are selected with the pointer or a finger can be
 * marked with the button below. With the keyboard the arrow keys go from sentence to sentence, and Enter marks one.
 */
export function PickWords({ docId, marked, onMark, full }: {
  docId: string;
  /** What is marked in this file already, as `tidy` writes it. */
  marked: readonly string[];
  onMark: (quote: string) => void;
  /** No more can be marked. */
  full: boolean;
}) {
  const { passages, total, loading, error, more, loadMore } = useDocumentPassages(docId);
  const region = React.useRef<HTMLDivElement>(null);
  const [at, setAt] = React.useState(0);
  const [selected, setSelected] = React.useState("");
  React.useEffect(() => { setAt(0); setSelected(""); }, [docId]);

  React.useEffect(() => {
    const look = () => {
      const selection = document.getSelection();
      const inHere = !!selection && !selection.isCollapsed && !!region.current?.contains(selection.anchorNode) && !!region.current.contains(selection.focusNode);
      setSelected(inHere ? tidy(selection.toString()) : "");
    };
    document.addEventListener("selectionchange", look);
    return () => document.removeEventListener("selectionchange", look);
  }, []);

  const pieces = React.useMemo(() => passages.map((passage, i) => ({ page: passage.page_number, sentences: sentencesOf(newIn(passage, passages[i - 1])) })), [passages]);
  const count = pieces.reduce((sum, { sentences }) => sum + sentences.length, 0);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const to = moveTo(e, at, count);
    if (to === null) return;
    e.preventDefault();
    setAt(to);
    region.current?.querySelector<HTMLElement>(`[data-n="${to}"]`)?.focus();
  };
  let n = 0;
  return (
    <div>
      <div
        ref={region} role="group" aria-label="The text of the file. The arrow keys go from sentence to sentence, and Enter marks one." onKeyDown={onKeyDown}
        // As much wider on each side as the ring around a sentence is, or it would be cut off.
        className="-mx-1.5 max-h-[21rem] overflow-y-auto overscroll-contain border-y border-border px-1.5 py-3 text-[0.9375rem] leading-7"
      >
        {pieces.map(({ page, sentences }, i) => (
          <React.Fragment key={i}>
            {page !== null && page !== pieces[i - 1]?.page && <p className={cn("text-sm font-semibold text-fg-muted", i > 0 && "mt-3")}>Page {formatNumber(page)}</p>}
            <span dir="auto" className="whitespace-pre-wrap break-words">
              {sentences.map((sentence) => {
                const mine = n++;
                const quote = tidy(sentence);
                const on = marked.includes(quote);
                if (!quote) return sentence;
                return (
                  // Not a <button>: the words in one cannot be selected.
                  <span
                    key={mine} role="button" data-n={mine} tabIndex={mine === at ? 0 : -1} aria-pressed={on} aria-disabled={(full && !on) || undefined}
                    onFocus={() => setAt(mine)}
                    onClick={() => { if (document.getSelection()?.isCollapsed !== false && (!full || on)) onMark(quote); }}
                    onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && (!full || on)) { e.preventDefault(); onMark(quote); } }}
                    className={cn("cursor-pointer box-decoration-clone rounded-[2px] py-0.5", on ? "bg-marker text-marker-fg" : "[@media(hover:hover)]:hover:bg-surface-raised [@media(hover:hover)]:hover:underline [@media(hover:hover)]:hover:decoration-accent [@media(hover:hover)]:hover:decoration-1 [@media(hover:hover)]:hover:underline-offset-4")}
                  >
                    {sentence}
                  </span>
                );
              })}{" "}
            </span>
          </React.Fragment>
        ))}
        {error ? <ErrorBox title="The text did not load" error={error} onRetry={loadMore} className="my-3" /> : loading && <div className="py-3"><Waiting label="Loading the text of the file" /></div>}
        {more && !loading && !error && <Button size="sm" variant="secondary" className="mt-3" onClick={loadMore}>Show more of the file ({formatNumber(passages.length)} of {formatNumber(total)} passages)</Button>}
      </div>
      <Button
        size="sm" variant="secondary" className="mt-3" disabled={!selected || full}
        // The selection would go with the press.
        onMouseDown={(e) => e.preventDefault()} onClick={() => { onMark(selected); document.getSelection()?.removeAllRanges(); }}
      >
        Mark the selected words
      </Button>
    </div>
  );
}
