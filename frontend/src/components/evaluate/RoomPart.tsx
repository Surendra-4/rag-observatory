"use client";

import * as React from "react";
import { intoView } from "@/components/citations/intoView";

/** The parts of the room, in the order of the work. The contents beside them lead to these addresses. */
export const PARTS = [
  { id: "test-questions", title: "Your test questions" },
  { id: "measure", title: "What to measure" },
  { id: "run", title: "Run it" },
  { id: "results", title: "Results" },
  { id: "compare", title: "Compare two" },
] as const;
export type PartId = (typeof PARTS)[number]["id"];

/** One part of the room, under a rule: its name, one sentence, its actions, and what it holds. */
export function RoomPart({ id, description, actions, children }: { id: PartId; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode }) {
  return (
    // The focus lands here when a link or a button leads here, so the keyboard goes on from this part.
    <section id={id} aria-labelledby={`${id}-title`} tabIndex={-1} className="min-w-0 border-t border-border pt-8 focus:outline-none xl:-scroll-mt-3">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="font-display text-[1.75rem] leading-tight tracking-[-0.012em] sm:text-[2rem]">{PARTS.find((part) => part.id === id)!.title}</h2>
          {description && <p className="mt-1.5 max-w-[60ch] text-pretty text-fg-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** After something went away that was pressed, such as the last run: the keyboard goes on from the part it was in, and not from the top of the page. */
export function keepFocus(id: PartId): void {
  window.setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) document.getElementById(id)?.focus({ preventScroll: true }); });
}

/** Puts a part on the screen, and the focus on it. */
export function goTo(id: PartId): void {
  const part = document.getElementById(id);
  intoView(part, "start");
  part?.focus({ preventScroll: true });
}
