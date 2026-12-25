"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";

/**
 * `value` is a percentage, or null while the length of the work is unknown: the
 * bar then pulses like a loading placeholder and shows no number. `label` may
 * hold markup; then `name` says it in plain words for screen readers.
 */
export function ProgressBar({ value, label, name, className }: { value: number | null; label?: React.ReactNode; name?: string; className?: string }) {
  const pct = value == null ? null : Math.max(0, Math.min(100, value));
  return (
    <div className={cn("text-sm", className)}>
      {label && (
        <div className="mb-1.5 flex justify-between gap-3">
          {/* min-w-0: a long label wraps or shortens beside the number instead of pushing it out of sight. */}
          <span className="min-w-0 break-words">{label}</span>
          {pct != null && <span className="shrink-0 tabular-nums">{pct.toFixed(0)}%</span>}
        </div>
      )}
      <div
        role="progressbar" aria-label={name ?? (typeof label === "string" ? label : undefined)} aria-valuenow={pct == null ? undefined : Math.round(pct)} aria-valuemin={0} aria-valuemax={100}
        className="h-1.5 overflow-hidden rounded-full bg-sunken forced-colors:border"
      >
        {pct == null
          // The same pulse as the loading placeholders (`waiting` in globals.css); still and lighter when motion is turned off.
          ? <div className="h-full bg-accent motion-safe:animate-[waiting_1.2s_ease-in-out_infinite_alternate] motion-reduce:opacity-40" />
          : <div className="h-full origin-left bg-accent forced-colors:bg-[Highlight] transition-transform duration-200 rtl:origin-right" style={{ transform: `scaleX(${pct / 100})` }} />}
      </div>
    </div>
  );
}
