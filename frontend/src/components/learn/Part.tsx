import * as React from "react";
import Link from "next/link";
import { ArrowRightIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/cn";
import styles from "./learn.module.css";
import { useVisitor } from "./useVisitor";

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

/** Where to see what was just read about: on the reader's own files, questions and indexes, or what a `visitor` has in their place. */
export function SeeLink({ own, visitor }: { own: Way; visitor: Way }) {
  const { href, text } = useVisitor() ? visitor : own;
  return (
    <Link href={href} className="link mt-1.5 inline-flex min-h-9 items-center gap-1.5 max-sm:min-h-11">
      {text}<ArrowRightIcon />
    </Link>
  );
}
