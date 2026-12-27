"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";
import { arrowStep } from "./keys";

/**
 * The line of a range input with the class `slider`, drawn behind it and filled up to `at`, which is a share of the whole. The
 * browser's own thumb is 1.5rem wide and stays inside the track, so everything drawn here does too.
 */
export function Track({ at, mark, className, children }: { at: number; /** Where a small mark stands on it. */ mark?: number; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("relative h-11", className)} style={{ "--at": at, "--mark": mark } as React.CSSProperties}>
      <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-border-strong/40" />
      <span aria-hidden="true" className="absolute start-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-ink" style={{ width: "calc(0.75rem + var(--at) * (100% - 1.5rem))" }} />
      {mark !== undefined && (
        <span aria-hidden="true" className="absolute top-1/2 h-4 w-px -translate-y-1/2 bg-border-strong" style={{ insetInlineStart: "calc(0.75rem - 1px + var(--mark) * (100% - 1.5rem))" }} />
      )}
      {children}
    </div>
  );
}

/**
 * A number between two ends, set by dragging or with the keyboard: arrows move one step, Page Up and Page Down
 * ten, Home and End go to the ends. `suggested` puts a mark on the track, and right under it a button that goes there.
 */
export function Slider({ label, description, value, min, max, step = 1, onChange, suggested, suggestedAs = "Suggested", format = formatNumber, aside, disabled, className }: {
  label: string;
  /** What moving it trades, in one line. */
  description?: React.ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  suggested?: number;
  /** What the button calls it, where "Suggested" would say too much: "As the site does it". */
  suggestedAs?: string;
  /** How a value reads: `(n) => plural(n, "cell")`. */
  format?: (value: number) => string;
  /** Beside the label, such as the setting's usual name as a `TermPill`. */
  aside?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const id = React.useId();
  // Counted in steps from `min`, so that 0.1 and 0.2 make 0.3.
  const fit = (n: number) => Number((min + Math.round((Math.min(max, Math.max(min, n)) - min) / step) * step).toFixed(6));
  const along = (n: number) => (max > min ? (Math.min(max, Math.max(min, n)) - min) / (max - min) : 0);
  const go = (n: number) => { const next = Math.min(max, fit(n)); if (next !== value) onChange(next); };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const page = { PageUp: 10, PageDown: -10 }[e.key] ?? 0;
    // Up is more, so the way down a list is the way back here.
    const steps = page || arrowStep(e, "x") || -arrowStep(e, "y");
    if (steps) go(value + steps * step);
    else if (e.key === "Home") go(min);
    else if (e.key === "End") go(max);
    else return;
    e.preventDefault();
  };

  return (
    <div className={cn(disabled && "opacity-60", className)}>
      <div className="flex items-baseline justify-between gap-4">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <label htmlFor={id} className="font-semibold">{label}</label>
          {aside}
        </span>
        {/* The slider itself says its value to a screen reader. */}
        <span aria-hidden="true" className="shrink-0 font-semibold tabular-nums">{format(value)}</span>
      </div>
      <Track at={along(value)} mark={suggested === undefined ? undefined : along(suggested)}>
        <input
          id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled} className="slider"
          aria-valuetext={format(value)} aria-describedby={description ? `${id}-description` : undefined}
          onChange={(e) => go(Number(e.target.value))} onKeyDown={onKeyDown}
        />
      </Track>
      {suggested !== undefined && (
        <button
          // Pressed, it has nothing more to do, so the keyboard goes on from the slider.
          type="button" disabled={disabled || value === suggested} onClick={() => { go(suggested); document.getElementById(id)?.focus(); }}
          className="link relative -mb-0.5 -mt-2 block min-h-6 rounded text-sm before:absolute before:-inset-x-2 before:-bottom-2 before:top-0 disabled:cursor-default disabled:text-fg-muted disabled:no-underline"
        >
          {suggestedAs}: {format(suggested)}
        </button>
      )}
      {/* The measure is that of the text around it: in its own small letters it would end lines that have room. */}
      {description && <div className={cn("max-w-[50ch]", suggested === undefined ? "-mt-1.5" : "mt-1")}><p id={`${id}-description`} className="text-sm text-fg-muted">{description}</p></div>}
    </div>
  );
}
