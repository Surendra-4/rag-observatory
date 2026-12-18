"use client";

import * as React from "react";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils/cn";
import { Button } from "./Button";

export function ErrorBox({ error, onRetry, className }: { error: ApiError | Error | null; onRetry?: () => void; className?: string }) {
  if (!error) return null;
  const requestId = error instanceof ApiError ? error.requestId : null;
  return (
    <div role="alert" className={cn("rounded-card border border-danger/40 bg-danger/5 p-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 flex-1 break-words font-medium">{error.message}</p>
        {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
      </div>
      {requestId && <p className="mt-2 break-all text-sm text-fg-muted">Reference: <span className="font-mono">{requestId}</span></p>}
    </div>
  );
}
