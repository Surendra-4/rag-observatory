import * as React from "react";
import { HowItWorks, Notes } from "@/components/ask/steps/words";
import { STEPS, type FILE_STEPS, type StepId } from "@/lib/learn/steps";
import { cn } from "@/lib/utils/cn";

export type FileStepId = (typeof FILE_STEPS)[number];

/** Lines of about 68 characters. "ch" is the width of a zero, which in this typeface is wider than most letters. */
export const LINE = "max-w-[58ch]";

/**
 * The inside of an open step, the same in every thread: what it does in one sentence, then what came out of it. Beside that,
 * or under it where the thread is narrow: what steers it, one thing to try, and the way to the longer explanation. The
 * wider the thread, the more of it the notes have.
 */
export function Sides({ id, children, notes }: {
  id: StepId;
  children: React.ReactNode;
  /** In place of the step's own lines. The way to the longer explanation comes after them. */
  notes?: React.ReactNode;
}) {
  return (
    <div className="grid gap-x-12 gap-y-6 [@container(min-width:62rem)]:grid-cols-[minmax(0,1fr)_clamp(16rem,80cqw-34rem,34rem)] [@container(min-width:62rem)]:items-baseline">
      <div className="min-w-0 space-y-5">
        <p className={LINE}>{STEPS[id].what}</p>
        {children}
      </div>
      <div className={cn("min-w-0 space-y-5", LINE)}>{notes ?? <Notes id={id} />}<HowItWorks id={id} /></div>
    </div>
  );
}
