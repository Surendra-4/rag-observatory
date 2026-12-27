import * as React from "react";
import { cn } from "@/lib/utils/cn";

/**
 * The top of every page: what this is, one sentence, and its one main action. A name that people gave goes in a
 * `<bdi dir="auto">`. With a `plate`, a small engraving at the right, the actions stand under the sentence; without one,
 * at the right. On a phone the plate is as small as a stamp and stands beside the title, reaching up into the room above it:
 * the sentence and the actions stay where they are without one. Under 380px it is smaller still, or "How it works" would take two
 * lines beside it, and on the narrowest there is no room for one.
 */
export function PageHeader({ title, description, actions, plate, className }: {
  title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode;
  /** One small engraving, from `components/plates/`. */
  plate?: React.ReactNode;
  className?: string;
}) {
  const does = actions && <div className={cn("flex flex-wrap items-center gap-3", !!plate && "mt-6 max-sm:col-span-2")}>{actions}</div>;
  return (
    <div className={cn("flex justify-between gap-x-10 gap-y-5 pb-8 pt-10", plate ? "items-start max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-0" : "flex-wrap items-end", className)}>
      <div className={cn("min-w-0 max-w-[44rem]", !!plate && "max-sm:contents")}>
        <h1 className="break-words font-display text-[2.5rem] font-normal leading-[1.08] tracking-[-0.015em] sm:text-[3rem]">{title}</h1>
        {description && <p className="mt-3 max-w-[54ch] text-balance text-lg leading-relaxed text-fg-muted max-sm:col-span-2">{description}</p>}
        {plate && does}
      </div>
      {plate ? <div className="shrink-0 max-sm:col-start-2 max-sm:row-start-1 max-sm:-mb-3 max-sm:-mt-7 max-sm:[&>svg]:h-20 max-[23.6875rem]:[&>svg]:h-16 max-[21.8125rem]:hidden">{plate}</div> : does}
    </div>
  );
}

/** A titled group of related things, such as settings: a fine rule, its heading, what is in it. */
export function Panel({ title, description, actions, children, className, id }: {
  title?: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string; id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("border-t border-border pb-4 pt-6", className)}>
      {(title || actions) && (
        <div className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", React.Children.toArray(children).length > 0 && "mb-5")}>
          <div className="min-w-0 max-w-[50ch]">
            {title && <h2 id={headingId} className="font-display text-2xl leading-tight tracking-[-0.01em]">{title}</h2>}
            {description && <p className="mt-1.5 text-fg-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** One number worth reading at a glance. */
export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0 border-t border-border pt-3">
      <p className="text-sm font-medium text-fg-muted">{label}</p>
      <p className="mt-1 break-words font-display text-[2.25rem] leading-tight lining-nums tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-sm text-fg-muted">{hint}</p>}
    </div>
  );
}

/** What to do when there is nothing here yet. */
export function EmptyState({ icon, title, children, action }: { icon?: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center border-y border-border px-6 py-12 text-center">
      {icon && <span aria-hidden="true" className="mb-3 text-[1.75rem] text-accent-text">{icon}</span>}
      <h2 className="font-display text-[1.75rem] leading-tight tracking-[-0.01em]">{title}</h2>
      {children && <div className="mt-2 max-w-[44ch] text-balance text-fg-muted">{children}</div>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}
