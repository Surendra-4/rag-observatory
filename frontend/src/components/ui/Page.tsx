import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** The top of every app page: what this is, one sentence, and its main actions. */
export function PageHeader({ title, description, actions, className }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-x-8 gap-y-4 pb-8 pt-10", className)}>
      <div className="max-w-[44rem]">
        <h1 className="text-[2.25rem] font-extrabold leading-tight tracking-[-0.035em] sm:text-[2.5rem]">{title}</h1>
        {description && <p className="mt-1.5 text-lg text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A titled group of related things. */
export function Panel({ title, description, actions, children, className, padded = true, id }: {
  title?: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string; padded?: boolean; id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("rounded-panel border border-border bg-surface", padded && "p-6 sm:p-7", className)}>
      {(title || actions) && (
        <div className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", React.Children.toArray(children).length > 0 && "mb-5", !padded && "px-6 pt-6 sm:px-7 sm:pt-7")}>
          <div className="min-w-0 max-w-[60ch]">
            {title && <h2 id={headingId} className="text-lg font-extrabold tracking-[-0.01em]">{title}</h2>}
            {description && <p className="mt-0.5 text-fg-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** One number worth reading at a glance. */
export function Stat({ label, value, hint, className }: { label: string; value: React.ReactNode; hint?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-card bg-surface-raised p-5", className)}>
      <p className="text-sm font-semibold text-fg-muted">{label}</p>
      <p className="mt-1 text-[1.75rem] font-extrabold leading-tight tracking-[-0.02em] [font-variant-numeric:tabular-nums]">{value}</p>
      {hint && <p className="mt-0.5 text-sm text-fg-muted">{hint}</p>}
    </div>
  );
}

/** What to do when there is nothing here yet. */
export function EmptyState({ icon, title, children, action, className }: { icon?: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center rounded-panel border border-dashed border-border-strong/50 px-6 py-12 text-center", className)}>
      {icon && <span aria-hidden="true" className="mb-4 grid h-14 w-14 place-items-center rounded-full bg-sunken text-2xl">{icon}</span>}
      <h2 className="text-xl font-extrabold">{title}</h2>
      {children && <div className="mt-1.5 max-w-[44ch] text-fg-muted">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** A plain data table with the house style. */
export function DataTable({ head, children, className, minWidth = "40rem" }: { head: Array<string | { label: string; right?: boolean }>; children: React.ReactNode; className?: string; minWidth?: string }) {
  return (
    <div className={cn("overflow-x-auto rounded-card border border-border", className)}>
      <table className="w-full text-left" style={{ minWidth }}>
        <thead className="bg-surface-raised text-sm text-fg-muted">
          <tr>
            {head.map((h) => {
              const { label, right } = typeof h === "string" ? { label: h, right: false } : h;
              return <th key={label} scope="col" className={cn("whitespace-nowrap px-4 py-3 font-bold", right && "text-right")}>{label || <span className="sr-only">Actions</span>}</th>;
            })}
          </tr>
        </thead>
        <tbody className="[&>tr+tr]:border-t [&>tr]:border-border [&_td]:px-4 [&_td]:py-3">{children}</tbody>
      </table>
    </div>
  );
}
