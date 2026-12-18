import * as React from "react";
import { cn } from "@/lib/utils/cn";

const TONES = {
  neutral: "bg-sunken text-fg",
  accent: "bg-accent-soft text-accent-text",
  warning: "bg-warning/15 text-warning",
  danger: "bg-danger/15 text-danger",
} as const;

export function Badge({ tone = "neutral", className, ...rest }: React.HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof TONES }) {
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-sm font-semibold", TONES[tone], className)} {...rest} />;
}
