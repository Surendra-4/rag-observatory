"use client";

import Link from "next/link";
import { IconButton } from "@/components/ui/IconButton";
import { CloseIcon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/Toast";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { learnHref } from "@/lib/learn/terms";
import { cn } from "@/lib/utils/cn";
import { experimentAnchor } from "./anchors";
import { putStripAway, useProgress } from "./progress";

/**
 * One line for the start of a room: the next experiment of the lab guide, with the way to it. It shows nothing once
 * all are done, or once someone has put it away. The page "How it works" can bring it back.
 */
export function GuideStrip({ className }: { className?: string }) {
  const { next, stripAway } = useProgress();
  const say = useToast();
  if (stripAway || !next) return null;

  const putAway = () => {
    putStripAway(true);
    say("The experiments are still in How it works");
    document.getElementById("main")?.focus({ preventScroll: true }); // the button is gone, and the focus with it
  };
  return (
    <aside aria-label="The next experiment" className={cn("flex items-center gap-2 border-y border-border py-1 text-start", className)}>
      <p className="min-w-0 flex-1 py-1.5">
        <span className="text-fg-muted">Experiment {LAB_GUIDE.indexOf(next) + 1} of {LAB_GUIDE.length}:</span>{" "}
        <Link href={learnHref(experimentAnchor(next.id))} className="font-display text-[1.0625rem] italic text-accent-text underline decoration-accent/40 decoration-1 underline-offset-4 hover:decoration-accent">{next.title}</Link>
      </p>
      <IconButton label="Put the experiments away" onClick={putAway}><CloseIcon /></IconButton>
    </aside>
  );
}
