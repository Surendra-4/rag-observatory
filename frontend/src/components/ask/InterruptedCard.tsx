"use client";

import { flushSync } from "react-dom";
import { Button } from "@/components/ui/Button";
import { useAsk } from "@/lib/ask/AskContext";
import { HEADING_ID, focusHeading } from "./heading";

/**
 * In the answer's place when the last question has none: the page that asked it was
 * reloaded or closed, or another tab is still writing it (and it shows here once done).
 */
export function InterruptedCard() {
  const { asked, unfinished, fileGone, askAgain, clear, busy } = useAsk();
  if (!asked || !unfinished) return null;
  const what = asked.mode === "passages" ? "search" : "answer";
  return (
    <section aria-live="polite" className="rounded-panel border border-border bg-surface p-6 shadow-card sm:p-8">
      <h1 id={HEADING_ID} tabIndex={-1} dir="auto" className="text-lg text-fg-muted">{asked.question}</h1>
      {unfinished === "elsewhere" ? (
        <p className="mt-4 text-xl text-fg-muted">
          {what === "search" ? "This search is running in another tab." : "This answer is being written in another tab."} It will show here when it’s done.
        </p>
      ) : (
        <>
          <p className="mt-4 text-xl text-fg-muted">The page was reloaded or closed before the {what} was finished.</p>
          {fileGone ? (
            <p className="mt-2 text-fg-muted">The file it looked in has been deleted, so it can’t be asked again.</p>
          ) : (
            // The card is replaced by the answer: carry on from the question at its top.
            <Button className="mt-5" disabled={busy} onClick={() => { flushSync(askAgain); focusHeading(); }}>Ask again</Button>
          )}
        </>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-5">
        <button type="button" className="chip" onClick={clear}>New question</button>
      </div>
    </section>
  );
}
