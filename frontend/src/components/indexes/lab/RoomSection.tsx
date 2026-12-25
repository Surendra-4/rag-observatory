"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";
import { cn } from "@/lib/utils/cn";

/** Where the links of the room lead: "#try" puts "Try a question" on the screen. "vectors" is the map, a figure inside "Build an index". */
export type SectionId = "vectors" | "build" | "your-indexes" | "benchmark" | "try" | "stress-test" | "your-own" | "server-indexes";

/** Told by each section that it is on the page, and that it is not any more. The room lists those that are. */
export const OnThePage = React.createContext<(id: SectionId, is: boolean) => void>(() => {});

/** One part of the Indexes room, under a rule: its name with the usual term beside it, one sentence, its actions, and what it holds. */
export function RoomSection({ id, title, term, description, actions, lead, beside, children }: {
  id: SectionId;
  title: string;
  /** A `TermPill`. */
  term?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** What to do first, under the sentence. */
  lead?: React.ReactNode;
  /** A figure at the side of the name, the sentence and the lead; after them where there is no room beside them. */
  beside?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const tell = React.useContext(OnThePage);
  // Before the first paint, so that the list is whole when the page is first seen.
  React.useLayoutEffect(() => {
    tell(id, true);
    return () => tell(id, false);
  }, [tell, id]);
  const head = (
    <div className={cn("flex flex-wrap items-end justify-between gap-x-6 gap-y-4", !beside && "mb-6")}>
      <div className="min-w-0 max-w-[54ch]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={`${id}-title`} className="font-display text-[1.75rem] leading-tight tracking-[-0.012em] sm:text-[2rem]">{title}</h2>
          {term}
        </div>
        {description && <p className="mt-1.5 text-pretty text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
  return (
    // The focus lands here when a link leads here, so the keyboard goes on from this section.
    <section id={id} aria-labelledby={`${id}-title`} tabIndex={-1} className="min-w-0 border-t border-border pt-8 focus:outline-none xl:-scroll-mt-3">
      {beside ? (
        // The map lies on its side from 34rem on. Any narrower it stands upright, and leaves the place beside it empty.
        <div className="mb-10 grid gap-x-10 gap-y-9 lg:grid-cols-[minmax(0,1fr)_36rem] lg:items-start">
          <div className="min-w-0">{head}{lead}</div>
          {beside}
        </div>
      ) : <>{head}{lead}</>}
      {children}
    </section>
  );
}

/** Puts a section on the screen and the focus on it. Returns false, and does neither, if it fills half the window already, as the map can. */
export function goTo(id: SectionId): boolean {
  const section = document.getElementById(id);
  if (!section) return false;
  const { top, bottom } = section.getBoundingClientRect();
  if (Math.min(bottom, window.innerHeight) - Math.max(top, 0) >= window.innerHeight / 2) return false;
  intoView(section, "start");
  section.focus({ preventScroll: true });
  return true;
}

/** The kinds of index there are to build, under what to do next in "Build an index". */
export const KINDS = "kinds";

/** Puts the kinds at the top of the screen, and the focus on them. */
export function goToKinds(): void {
  const kinds = document.getElementById(KINDS);
  intoView(kinds, "start");
  kinds?.focus({ preventScroll: true });
}

/** The same as a link, for a section that is empty until something is built. */
export const ChooseAKind = ({ children = "Choose a kind to build" }: { children?: string }) => <a href={`#${KINDS}`} className="link">{children}</a>;

/** The `ref` of a button that can go away: if the keyboard is on it then, it goes on from the start of the section. */
export function keepPlace(button: HTMLButtonElement): () => void {
  return () => { if (button === document.activeElement) button.closest("section")?.focus({ preventScroll: true }); };
}
