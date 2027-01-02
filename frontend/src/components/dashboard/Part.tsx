import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";

/** A part of the dashboard: its name, and what it says of itself, stand in the margin where there is one, and its numbers beside them. */
export function Part({ title, description, actions, children }: { title: string; description: string; actions?: React.ReactNode; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <section aria-labelledby={id} className="grid gap-x-16 gap-y-6 border-t border-border py-9 lg:grid-cols-[15rem_minmax(0,1fr)] lg:py-11">
      <div className="min-w-0">
        <h2 id={id} className="font-display text-[1.75rem] font-normal leading-tight tracking-[-0.012em]">{title}</h2>
        <p className="mt-1.5 max-w-[50ch] text-fg-muted">{description}</p>
        {actions && <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** A heading inside a part. */
export function PartHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="font-display text-[1.375rem] font-normal leading-snug tracking-[-0.01em]">{children}</h3>;
}

export interface Count {
  name: string;
  /** The name as it is shown, where a word in it explains itself. */
  shown?: React.ReactNode;
  /** Undefined where the server did not send it, which is said and not taken for none. */
  count: number | undefined;
  /** More about the number: where it comes from. */
  remark?: React.ReactNode;
}

/** Counts under each other, set like a table in a book: the names, the numbers in line, and under a name what there is to say of its number. */
export function Counts({ rows, className }: { rows: readonly Count[]; className?: string }) {
  return (
    <dl className={cn("max-w-[28rem] divide-y divide-border border-b border-t border-border border-t-accent", className)}>
      {rows.map(({ name, shown, count, remark }) => (
        <div key={name} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-6 py-2.5">
          <dt>{shown ?? name}</dt>
          <dd className="text-end font-semibold tabular-nums">{formatNumber(count)}</dd>
          {remark && <dd className="col-start-1 text-sm text-fg-muted">{remark}</dd>}
        </div>
      ))}
    </dl>
  );
}
