"use client";

import { cn } from "@/lib/utils/cn";

export function Toggle({ checked, onChange, label, disabled }: {
  checked: boolean; onChange: (checked: boolean) => void; label?: string; disabled?: boolean;
}) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        // Seven units high to the eye, eleven to a thumb.
        "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors duration-150 before:absolute before:-inset-x-1 before:-inset-y-2.5 disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "border-ink bg-ink hover:opacity-90 forced-colors:bg-[Highlight]" : "border-border-strong bg-surface hover:border-fg",
      )}
    >
      <span
        aria-hidden="true"
        className={cn("h-5 w-5 rounded-full transition-transform duration-150 forced-colors:bg-[ButtonText]", checked ? "translate-x-[23px] bg-ink-fg rtl:-translate-x-[23px]" : "translate-x-[3px] bg-border-strong rtl:-translate-x-[3px]")}
      />
    </button>
  );
}
