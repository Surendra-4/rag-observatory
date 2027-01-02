"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils/cn";
import { Popover, type Trigger } from "./Popover";

/** What pressing a term shows. */
export interface Explanation {
  text: React.ReactNode;
  /** Where the longer version is, such as "/learn/glossary#bm25". */
  more?: string;
}

/**
 * A plain name with its usual term beside it, so that people pick up the word by using the product.
 * Pressing the term explains it.
 */
export function Term({ name, className, ...pill }: { name: string; term: string; explanation?: Explanation; className?: string }) {
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-2 gap-y-1", className)}>
      <span>{name}</span>
      <TermPill name={name} {...pill} />
    </span>
  );
}

/** Small and quiet after the plain name. One that explains itself is dotted underneath, as such words are in a dictionary online. */
const TERM = "relative inline-block text-start text-sm font-medium leading-tight tracking-normal text-fg-muted";

/** The term on its own, for where its plain name is already in sight. Without an explanation it is only a word. */
export function TermPill({ name, term, explanation, className }: { name?: string; term: string; explanation?: Explanation; className?: string }) {
  if (!explanation) return <span className={cn(TERM, className)}>{term}</span>;
  return (
    <Popover
      title={name ? `${name} (${term})` : term}
      trigger={
        <button
          type="button" aria-label={`${term}: what it means`}
          // Its box is higher than its line by what the margins take back, and the space around that answers too, so a thumb can find it.
          className={cn(TERM, "z-[1] -my-1 rounded-[2px] py-1 underline decoration-dotted decoration-1 underline-offset-4 transition-colors before:absolute before:-inset-x-1.5 before:-inset-y-2 hover:text-accent-text aria-expanded:text-accent-text", className)}
        >
          {term}
        </button>
      }
    >
      {(close) => (
        <>
          <div className="leading-relaxed">{explanation.text}</div>
          {explanation.more && <Link href={explanation.more} onClick={close} className="link mt-3 inline-block">Read more</Link>}
        </>
      )}
    </Popover>
  );
}

/**
 * A word that may be new, where it stands in a sentence. Pressed, it is explained where the reader is. It is a link to the
 * longer version, which is where it leads without scripts, or with a key held down for a new tab.
 */
export function Word({ name, term, explanation, children }: { name?: string; term: string; explanation: Required<Explanation>; children: React.ReactNode }) {
  return (
    <Popover
      title={name ? `${name} (${term})` : term}
      trigger={
        // The trigger is typed as a button: a link takes all that a Popover gives one.
        (
          <Link
            href={explanation.more} prefetch={false} data-word=""
            onClick={(event) => { if (!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) event.preventDefault(); }}
            // Above what stretches a link over a whole entry, and with room around it for a thumb.
            className="relative z-[1] rounded-[2px] underline decoration-accent decoration-dotted decoration-1 underline-offset-4 before:absolute before:-inset-x-1 before:-inset-y-2.5 hover:text-accent-text aria-expanded:text-accent-text"
          >
            {children}
          </Link>
        ) as unknown as Trigger
      }
    >
      {(close) => (
        <>
          <div className="leading-relaxed">{explanation.text}</div>
          <Link href={explanation.more} onClick={close} className="link mt-3 inline-block">Read more</Link>
        </>
      )}
    </Popover>
  );
}

/** A "?" beside what it is about: help that stays out of the way until someone wants it. */
export function Help({ title, more, className, children }: {
  /** What it is about, and the title of what opens. */
  title: string;
  /** Where the longer version is, such as "/learn/glossary#bm25". */
  more?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Popover
      title={title}
      trigger={
        <button
          type="button" aria-label={`${title}: what it means`}
          className={cn("relative z-[1] inline-grid h-5 w-5 shrink-0 place-items-center rounded-full border border-border-strong font-sans text-xs font-semibold not-italic leading-none tracking-normal text-fg-muted transition-colors before:absolute before:-inset-3 hover:border-accent hover:text-accent-text aria-expanded:border-accent aria-expanded:bg-accent-soft aria-expanded:text-accent-text", className)}
        >
          ?
        </button>
      }
    >
      {(close) => (
        <>
          <div className="leading-relaxed">{children}</div>
          {more && <Link href={more} onClick={close} className="link mt-3 inline-block">Read more</Link>}
        </>
      )}
    </Popover>
  );
}
