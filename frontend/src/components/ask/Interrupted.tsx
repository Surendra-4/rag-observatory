"use client";

import { Button } from "@/components/ui/Button";
import { useAsk } from "@/lib/ask/AskContext";
import { QUESTION_CHARS, roomFor } from "@/lib/ask/question";
import { formatNumber } from "@/lib/utils/format";
import { useAskAgain } from "./askAgain";

/** Under what says that a question has no answer: the way to ask it once more, or why there is none. `turn`: its place, once it has ended. */
export function AskAgain({ turn }: { turn?: number }) {
  const { asked, fileGone } = useAsk();
  const askAgain = useAskAgain();
  if (fileGone) return <p className="text-[0.9375rem] text-fg-muted">The file it looked in has been deleted, so it can’t be asked again.</p>;
  // Only from before the page had this limit: the server would refuse it every time.
  if (asked && roomFor("question", asked.question).refusal) return <p className="text-[0.9375rem] text-fg-muted">A question can have at most {formatNumber(QUESTION_CHARS)} characters, so this one can’t be asked again as it is.</p>;
  return askAgain && <Button variant="secondary" onClick={() => askAgain(turn)}>Ask again</Button>;
}

/**
 * In the answer's place when the last question has none: the page that asked it was
 * reloaded or closed, or another tab is still writing it (and it shows here once done).
 */
export function Interrupted() {
  const { asked, unfinished } = useAsk();
  const what = asked?.mode === "passages" ? "search" : "answer";
  if (unfinished === "elsewhere") {
    return (
      <p className="max-w-[42rem] text-[1.0625rem] leading-7 text-fg-muted">
        {what === "search" ? "This search is running in another tab." : "This answer is being written in another tab."} It will show here when it’s done.
      </p>
    );
  }
  return (
    <div className="max-w-[42rem] space-y-4">
      <p className="text-[1.0625rem] leading-7 text-fg-muted">The page was reloaded or closed before the {what} was finished.</p>
      <AskAgain />
    </div>
  );
}
