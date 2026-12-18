import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** A titled block on the desk. Blocks are divided by space and a rule, never boxed. */
export function Section({ title, description, actions, children, className }: {
  title: string; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string;
}) {
  return (
    <section className={cn("border-t border-border pt-6 first:border-t-0 first:pt-0", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="max-w-[65ch]">
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-1 text-fg-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** Label and value pairs, one per line. */
export function Facts({ rows, className }: { rows: Array<[label: string, value: React.ReactNode]>; className?: string }) {
  return (
    <dl className={cn("divide-y divide-border", className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-6 py-2.5">
          <dt className="text-fg-muted">{label}</dt>
          <dd className="min-w-0 break-words text-right font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Waiting({ label, lines = 3 }: { label: string; lines?: number }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => <div key={i} className="waiting h-4" style={{ width: `${[92, 100, 64][i % 3]}%` }} />)}
    </div>
  );
}
