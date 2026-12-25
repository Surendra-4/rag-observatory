"use client";

import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** A choice to tick, saved with a form or acted on later. For a setting that applies at once, use `Toggle`. */
export function Checkbox({ checked, onChange, label, description, disabled, className }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const id = React.useId();
  return (
    <label className={cn("flex cursor-pointer items-start gap-3 max-sm:min-h-11 max-sm:py-2.5", disabled && "cursor-not-allowed opacity-60", className)}>
      <input
        type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)}
        aria-labelledby={`${id}-label`} aria-describedby={description ? `${id}-description` : undefined} className="checkbox mt-0.5"
      />
      <span className="min-w-0">
        <span id={`${id}-label`}>{label}</span>
        {description && <span id={`${id}-description`} className="block max-w-[50ch] text-pretty text-sm text-fg-muted">{description}</span>}
      </span>
    </label>
  );
}
