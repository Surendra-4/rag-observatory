"use client";

import * as React from "react";
import { calm } from "@/lib/utils/calm";
import { cn } from "@/lib/utils/cn";

/** How far from the edge of the row the chosen one is brought: past the part that fades out (2.5rem in globals.css). */
const FADE = 40;

/** Notes on the row itself, for the stylesheet, on which sides there is more of it than fits. */
function sayWhatIsLeft(row: HTMLElement) {
  const passed = Math.abs(row.scrollLeft); // it counts down from 0 where the text runs from the right
  const left = row.scrollWidth - row.clientWidth - passed;
  const more = [passed > 1 && "before", left > 1 && "after"].filter(Boolean).join(" ");
  if (more) row.dataset.more = more;
  else delete row.dataset.more;
}

/**
 * A row of tabs or filters. On a phone it stays one line, so that none is left alone on a second one: it scrolls sideways,
 * fades out on the side where there is more of it, and brings the chosen one into sight. In a wider window it has as many
 * lines as it needs. `chosen`: which one is on, by whatever name.
 */
export function OneRow({ chosen, className, ...rest }: React.HTMLAttributes<HTMLDivElement> & { chosen: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const opened = React.useRef(false);

  // Both before the paint: neither the fade nor the first place of the row is seen to come.
  React.useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const look = () => sayWhatIsLeft(row);
    look();
    // Its words get wider once the typeface is there, while the row stays as it is.
    const observer = new ResizeObserver(look);
    for (const box of [row, ...row.children]) observer.observe(box);
    row.addEventListener("scroll", look, { passive: true });
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", look);
    };
  }, []);

  React.useLayoutEffect(() => {
    const row = ref.current;
    const one = row && [...row.children].find((child) => child.matches("[aria-selected=true], [aria-pressed=true]"));
    if (!one || row.scrollWidth <= row.clientWidth) return;
    const [room, at] = [row.getBoundingClientRect(), one.getBoundingClientRect()];
    const [before, after] = [at.left - room.left - FADE, at.right - room.right + FADE];
    const left = before < 0 ? before : after > 0 ? after : 0;
    if (left) row.scrollBy({ left, behavior: opened.current && !calm() ? "smooth" : "auto" });
    opened.current = true;
  }, [chosen]);

  return <div ref={ref} className={cn("one-row", className)} {...rest} />;
}
