"use client";

import { Checkbox } from "@/components/ui/Checkbox";
import { chapterWith } from "@/lib/learn/addresses";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { cn } from "@/lib/utils/cn";
import { experimentAnchor } from "./anchors";
import { Chapter } from "./Chapter";
import styles from "./learn.module.css";
import { Moved } from "./Moved";
import { putStripAway, useProgress } from "./progress";
import { useVisitor } from "./useVisitor";

/** The lab guide: what each experiment teaches, which of them are done, and the way to the chapter that has it. Without an account there is nothing to tick yet. */
export function Experiments() {
  const visitor = useVisitor();
  const { done, stripAway, next } = useProgress();
  return (
    <Chapter id="experiments" line={visitor ? "To do with files of your own, once you have an account." : <span role="status">{done.length} of {LAB_GUIDE.length} done, kept in this browser.</span>}>
      <ol>
        {LAB_GUIDE.map(({ id, title, learn }, i) => (
          <Moved key={id} anchor={experimentAnchor(id)} n={i + 1} name={title} lead={learn} done={done.includes(id)} chapter={chapterWith(experimentAnchor(id))!}
            mark={visitor ? (i ? undefined : "Begin here") : next?.id === id ? "Next" : undefined} />
        ))}
      </ol>
      {!visitor && (
        <div className={cn(styles.indent, "mt-10 max-w-[var(--measure)] border-t border-border pt-4")}>
          <Checkbox className="w-fit" label="Show the next experiment in Ask and Indexes" checked={!stripAway} onChange={(shown) => putStripAway(!shown)} />
        </div>
      )}
    </Chapter>
  );
}
