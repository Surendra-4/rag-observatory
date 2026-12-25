"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { moveTo } from "./keys";

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** The usual term for it, after the label in brackets: "Clusters (IVF)". Where there is no room for both, only the label is shown. */
  term?: string;
  /** A name that somebody's choices made, which can be long: it is cut short where there is no room for it. */
  long?: boolean;
  /** Shown instead of the label, which then names it for screen readers and on hover. */
  icon?: React.ReactNode;
  disabled?: boolean;
}

/**
 * One choice out of two to four short ones, all in sight: "Cards" or "Details". For more, or longer ones, use
 * `Select`. One stop for the Tab key; the arrow keys choose.
 */
export function SegmentedControl<T extends string>({ label, options, value, onChange, disabled, className }: {
  label: string;
  options: ReadonlyArray<Segment<T>>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const open = options.filter((o) => !o.disabled);
  const reachable = open.some((o) => o.value === value) ? value : open[0]?.value;
  /** Where one choice has a term or a long name, that one alone gives way when room is short. */
  const givesWay = (o: Segment<T>) => !!o.term || !!o.long;
  const oneGives = options.some(givesWay);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const to = moveTo(e, open.findIndex((o) => o.value === reachable), open.length);
    if (to === null || disabled) return;
    e.preventDefault();
    onChange(open[to].value);
    e.currentTarget.querySelector<HTMLElement>(`[data-value="${CSS.escape(open[to].value)}"]`)?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} onKeyDown={onKeyDown} className={cn("segments", className)}>
      {options.map((o) => (
        <button
          key={o.value} type="button" role="radio" data-value={o.value} aria-checked={o.value === value} tabIndex={o.value === reachable ? 0 : -1}
          disabled={disabled || o.disabled} aria-label={o.icon ? o.label : undefined} title={o.icon ? o.label : undefined} onClick={() => onChange(o.value)}
          className={cn("segment", o.icon ? "w-6 shrink-0" : "px-px", oneGives && !givesWay(o) && "shrink-0")}
        >
          {o.icon ?? (
            // One line high: a term that does not fit beside the label goes to the next line, out of sight.
            <span className="flex h-5 max-w-full flex-wrap justify-center gap-x-1 overflow-hidden">
              <span className="max-w-full truncate">{o.label}</span>
              {o.term && <> <span>({o.term})</span></>}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
