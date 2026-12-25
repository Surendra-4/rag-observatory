"use client";

import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils/cn";
import { Button } from "./Button";
import { ProblemIcon } from "./icons";

/** What went wrong and what to do about it, in the wine red of an error. `title`, when given, is a short heading above the message. */
export function ErrorBox({ error, title, onRetry, className }: { error: ApiError | Error | null; title?: string; onRetry?: () => void; className?: string }) {
  if (!error) return null;
  const requestId = error instanceof ApiError ? error.requestId : null;
  return (
    <div role="alert" className={cn("flex items-start gap-3 rounded border border-danger/40 bg-danger/5 p-4", className)}>
      <span aria-hidden="true" className="grid h-6 shrink-0 place-items-center text-xl text-danger"><ProblemIcon /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 max-w-[50ch] flex-1 basis-48 break-words">
            {title && <p className="font-semibold text-danger">{title}</p>}
            <p className="font-medium">{error.message}</p>
          </div>
          {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
        </div>
        {requestId && <p className="mt-2 break-all text-sm text-fg-muted">Reference: <span className="font-mono">{requestId}</span></p>}
      </div>
    </div>
  );
}
