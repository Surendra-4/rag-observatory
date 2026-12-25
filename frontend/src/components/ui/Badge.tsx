import * as React from "react";
import { cn } from "@/lib/utils/cn";

const TONES = {
  neutral: "bg-sunken text-fg-muted",
  accent: "bg-accent-soft text-accent-text",
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  danger: "bg-danger/10 text-danger",
} as const;

/** One or two words that say how something stands: "In use", "Private". */
export function Badge({ tone = "neutral", className, ...rest }: React.HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof TONES }) {
  return <span className={cn("inline-flex items-center rounded-[4px] px-2 py-0.5 text-[0.8125rem] font-semibold leading-5", TONES[tone], className)} {...rest} />;
}
