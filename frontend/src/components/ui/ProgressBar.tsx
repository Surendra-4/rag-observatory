"use client";

import { cn } from "@/lib/utils/cn";

export function ProgressBar({ value, label, className }: { value: number; label?: string; className?: string }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className={cn("text-sm", className)}>
      {label && <div className="mb-1.5 flex justify-between gap-3"><span>{label}</span><span>{pct.toFixed(0)}%</span></div>}
      <div role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-sunken">
        <div className="h-full origin-left bg-ink transition-transform duration-200" style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
    </div>
  );
}
