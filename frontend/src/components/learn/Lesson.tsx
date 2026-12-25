"use client";

import * as React from "react";
import { CheckIcon, ChevronIcon } from "@/components/ui/icons";
import { Numeral } from "@/components/ui/Numeral";
import { TermPill, type Explanation } from "@/components/ui/Term";
import { cn } from "@/lib/utils/cn";
import styles from "./learn.module.css";

/** The name of a step, a kind of index or an experiment. */
export const NAME = "font-display text-[1.5rem] font-normal leading-8 tracking-[-0.008em]";
/** The one sentence to take away from it. */
export const LEAD = "mt-1.5 max-w-[var(--measure)] text-[1.125rem] font-medium leading-relaxed";

/**
 * One numbered entry of a chapter: its name and the sentence to take away, which stay, and what opens below them. What
 * is inside takes its places in the columns of the chapter by itself; `styles.side` stands in the margin.
 */
export function Lesson({ anchor, n, name, term, explanation, lead, done, open, onOpenChange, children }: {
  /** Its address on the page. Whoever is sent there lands on it, and it takes the focus. */
  anchor: string;
  n: number;
  name: string;
  term?: string;
  explanation?: Explanation;
  lead: string;
  done?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const panel = React.useId();
  const takeAway = React.useId();
  // Made on first opening, then kept.
  const [made, setMade] = React.useState(open);
  if (open && !made) setMade(true);
  return (
    <li id={anchor} tabIndex={-1} className={cn(styles.entry, "focus:outline-none")}>
      <Numeral n={n} arabic className={cn(styles.mark, "text-[1.375rem] leading-8")} />
      <div className={styles.head}>
        <div className="relative flex items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className={cn(NAME, "min-w-0")}>
              <button type="button" aria-expanded={open} aria-controls={panel} aria-describedby={takeAway} onClick={() => onOpenChange(!open)} className={styles.toggle}>{name}</button>
            </h3>
            {term && <TermPill name={name} term={term} explanation={explanation} />}
            {done && <span className="inline-flex items-center gap-1 text-sm font-semibold text-success"><CheckIcon />Done<span className="sr-only">.</span></span>}
          </div>
          <span aria-hidden="true" className="grid h-8 place-items-center text-fg-muted"><ChevronIcon className={cn("transition-transform duration-200", open && "rotate-180")} /></span>
        </div>
      </div>
      <p id={takeAway} className={LEAD}>{lead}</p>
      <div id={panel} hidden={!open} className={styles.panel}>{made && children}</div>
    </li>
  );
}
