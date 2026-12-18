"use client";

import { cn } from "@/lib/utils/cn";

export function Toggle({ checked, onChange, label, disabled, id }: {
  checked: boolean; onChange: (checked: boolean) => void; label?: string; disabled?: boolean; id?: string;
}) {
  return (
    <button
      type="button" role="switch" id={id} aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "border-ink bg-ink" : "border-border-strong bg-surface",
      )}
    >
      <span
        aria-hidden="true"
        className={cn("h-4 w-4 rounded-full transition-transform duration-150", checked ? "translate-x-[1.5rem] bg-ink-fg" : "translate-x-1 bg-fg-muted")}
      />
    </button>
  );
}
