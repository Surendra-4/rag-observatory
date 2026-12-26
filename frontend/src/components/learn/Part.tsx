import * as React from "react";
import { cn } from "@/lib/utils/cn";
import styles from "./learn.module.css";

export { SeeLink } from "./SeeLink";

/** The name of a step, a kind of index or an experiment. */
export const NAME = "font-display text-[1.5rem] font-normal leading-8 tracking-[-0.008em]";
/** The one sentence to take away from it. */
export const LEAD = "mt-1.5 max-w-[var(--measure)] text-[1.125rem] font-medium leading-relaxed";
/** The small title of a thing said about a step, an index or an experiment. */
export const LABEL = "font-display text-[1.125rem] italic leading-snug";

/** One thing said about a step, an index or an experiment, under its own small title. With `runIn` the title opens the first line of the text. */
export function Part({ title, runIn, children, className }: { title: string; runIn?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("reading", runIn && styles.runIn, className)}>
      <p className={cn(LABEL, styles.label, !runIn && "mb-1")}>{title}</p>
      {children}
    </div>
  );
}

/** What happens or what to do, in order. */
export function InOrder({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="space-y-1.5">
      {steps.map((step, i) => (
        <li key={step} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2">
          <span aria-hidden="true" className="tabular-nums text-fg-muted">{i + 1}</span>{step}
        </li>
      ))}
    </ol>
  );
}

export type Way = { href: string; text: string };

/** For someone without an account: the way to one, and from there to the room at `href`. The text says so. */
export const signUpFor = (href: string, text: string): Way => ({ href: `/signup?next=${encodeURIComponent(href)}`, text });
