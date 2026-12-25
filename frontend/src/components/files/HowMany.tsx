"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { intoView } from "@/components/citations/intoView";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils/cn";
import { formatNumber, plural } from "@/lib/utils/format";

/**
 * Under a list of passages that scrolls with the page: how many of them are there, and a button for all of them. While
 * all are shown it stays in sight, so that a long file never stands between someone and what comes after it.
 */
export function HowMany({ shown, total, all, onAll, part }: {
  shown: number;
  total: number;
  all: boolean;
  onAll: (all: boolean) => void;
  /** What the list is in. The page goes back to it when there are fewer, or it would stand somewhere below. */
  part: React.RefObject<HTMLElement | null>;
}) {
  const change = () => {
    flushSync(() => onAll(!all));
    if (all) intoView(part.current, "nearest");
  };
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 py-3", all && "sticky bottom-[var(--uploads-dock,0px)] -mt-px border-y border-border bg-bg")}>
      <p className="tabular-nums">{shown < total ? `${formatNumber(shown)} of` : "All"} {plural(total, "passage")} are shown.</p>
      <Button size="sm" variant="secondary" onClick={change}>{all ? "Show fewer" : "Show all"}</Button>
    </div>
  );
}
