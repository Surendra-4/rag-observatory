import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { CheckIcon, InfoIcon, WarningIcon } from "./icons";

const TONES = {
  /** Good to know: a limit, what is left out and why, what a number does not say. Set between two fine rules. */
  plain: { box: "border-y border-border py-3.5", mark: <InfoIcon className="text-fg-muted" /> },
  success: { box: "rounded border border-success/30 bg-success/5 p-4", mark: <CheckIcon className="text-success" /> },
  warning: { box: "rounded border border-warning/40 bg-warning/5 p-4", mark: <WarningIcon className="text-warning" /> },
} as const;

/** Something to know at the place where it matters. For what went wrong, use `ErrorBox`. */
export function Note({ tone = "plain", title, children, action, className }: {
  tone?: keyof typeof TONES; title?: string; children?: React.ReactNode; action?: React.ReactNode; className?: string;
}) {
  const { box, mark } = TONES[tone];
  return (
    <div className={cn("flex items-start gap-3", box, className)}>
      <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center text-lg">{mark}</span>
      <div className="min-w-0 max-w-[50ch] flex-1 text-pretty break-words">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(!!title && "text-fg-muted")}>{children}</div>}
        {action && <div className="mt-3">{action}</div>}
      </div>
    </div>
  );
}
