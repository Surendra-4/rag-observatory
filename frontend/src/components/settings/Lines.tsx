import * as React from "react";
import { cn } from "@/lib/utils/cn";

/** Lines with a hairline between them: what a list of settings or of facts in a `Panel` is set in. */
export const LINES = "divide-y divide-border";

/** One line of a `dl`: a name, what it is, and what else there is to say of that. On a narrow screen the note goes under the two, and so does a value that has no room beside its name. */
export function Fact({ name, value, note }: { name: React.ReactNode; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-0.5 py-3 md:grid md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <dt className="font-semibold">{name}</dt>
      <dd className={cn("max-md:contents md:min-w-0 md:break-words", !!note && "md:grid md:grid-cols-[minmax(0,10rem)_minmax(0,1fr)] md:items-baseline md:gap-x-6")}>
        <span className="min-w-0 break-words tabular-nums">{value}</span>
        {note && <p className="text-sm text-fg-muted max-md:basis-full">{note}</p>}
      </dd>
    </div>
  );
}

/** One thing to change: its name, what it is now, and what changes it at the end of the line. `children` go under it, such as a reason or an error. */
export function Line({ name, value, control, wraps = false, children, as: Tag = "div", className }: {
  name: React.ReactNode; value?: React.ReactNode; control?: React.ReactNode;
  /** Where there is no room for both, what changes it goes under the name, as a row of buttons does. Else the name takes a second line. */
  wraps?: boolean;
  children?: React.ReactNode; as?: "div" | "li"; className?: string;
}) {
  return (
    <Tag className={cn("py-2", className)}>
      <div className={cn("flex min-h-11 items-center justify-between gap-x-6 gap-y-2", wraps && "flex-wrap")}>
        <div className="min-w-0 max-w-full">{name}</div>
        {(value || control) && <div className={cn("ms-auto flex items-center gap-x-4 gap-y-2", wraps ? "max-w-full flex-wrap justify-end" : "shrink-0")}>{value}{control}</div>}
      </div>
      {children}
    </Tag>
  );
}

/** A field on a line: its label at the start, then the field, and under that one sentence about it (`hint`) or whatever else belongs to it. */
export function FieldLine({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-8 gap-y-1.5 py-4 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <label htmlFor={htmlFor} className="font-semibold md:pt-2.5">{label}</label>
      <div className="min-w-0">
        {children}
        {hint && <p id={hintId(htmlFor)} className="mt-1.5 text-sm text-fg-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** What a field in a `FieldLine` is described by, so that its hint is read out with it. */
export const hintId = (field: string) => `${field}-hint`;
