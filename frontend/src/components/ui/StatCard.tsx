"use client";

import * as React from "react";
import { Card } from "./Card";
import { AnimatedNumber } from "./motion";
import { cn } from "@/lib/utils/cn";

/**
 * Headline metric tile: an icon chip, a count-up value, a label, and an
 * optional hint. Used on the dashboard. Hover lifts + glows.
 */
export function StatCard({
  label,
  value,
  hint,
  icon,
  format,
  tone = "accent",
  className,
}: {
  label: string;
  value: number;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  format?: (n: number) => string;
  tone?: "accent" | "success" | "warning" | "danger";
  className?: string;
}) {
  const toneRing: Record<string, string> = {
    accent: "text-accent",
    success: "text-success",
    warning: "text-warning",
    danger: "text-danger",
  };
  return (
    <Card variant="gradient" interactive className={cn("flex items-start gap-3", className)}>
      {icon && (
        <span
          className={cn(
            "grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-border/60 bg-surface-raised/60 text-[1.3rem]",
            toneRing[tone]
          )}
        >
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <div className="font-display text-2xl font-semibold leading-none tracking-tight">
          <AnimatedNumber value={value} format={format} />
        </div>
        <div className="mt-1.5 text-xs font-medium uppercase tracking-wide text-fg-muted">
          {label}
        </div>
        {hint != null && <div className="mt-0.5 text-xs text-fg-muted/80">{hint}</div>}
      </div>
    </Card>
  );
}
