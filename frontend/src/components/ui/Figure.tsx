import * as React from "react";
import { cn } from "@/lib/utils/cn";

/**
 * A picture of real data with its caption under it: "Figure 1." and one plain sentence that says what it shows, or what was
 * found. The number is counted by the stylesheet, in the order of the page; a figure that is not shown is not counted. The
 * count starts again inside a box with a `container-type`, because the browser keeps counters in there apart: put such a box
 * inside the figure, not around it, or give the number as `n`. The caption is its name to a screen reader, so the picture
 * inside needs words of its own only where it says more than that.
 */
export function Figure({ caption, n, id, className, children }: {
  caption: React.ReactNode;
  /** Only for a figure that is spoken of elsewhere by a number that must not move. It is then left out of the count. */
  n?: number;
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const captionId = React.useId();
  return (
    <figure id={id} aria-labelledby={captionId} data-n={n} className={cn("figure min-w-0", className)}>
      {children}
      <figcaption id={captionId} className="mt-4 max-w-[74ch] text-pretty font-display text-[1.0625rem] italic leading-normal text-fg-muted">
        <span className="figure-number me-0.5 not-italic text-fg">{n !== undefined && `Figure ${n}.`}</span> {caption}
      </figcaption>
    </figure>
  );
}
