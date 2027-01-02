import * as React from "react";
import { cn } from "@/lib/utils/cn";
import { WaitingWords } from "./WaitingWords";

/** A part of a page: a fine rule, its heading, what is in it. Never a box. One of `level` 3 divides a section, and has no rule of its own. */
export function Section({ title, description, actions, level = 2, id, className, children }: {
  title: React.ReactNode;
  /** One sentence. */
  description?: React.ReactNode;
  /** At the far end of the heading's line. */
  actions?: React.ReactNode;
  level?: 2 | 3;
  id?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  const own = React.useId();
  const titleId = id ? `${id}-title` : own;
  const Title = `h${level}` as const;
  return (
    <section id={id} aria-labelledby={titleId} className={cn(level === 2 ? "mt-14 border-t border-border pt-8" : "mt-10", className)}>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div className="min-w-0">
          <Title id={titleId} className={cn("break-words font-display leading-tight", level === 2 ? "text-[1.75rem] tracking-[-0.012em] sm:text-[2rem]" : "text-[1.375rem]")}>{title}</Title>
          {description && <p className="mt-1.5 max-w-[54ch] text-pretty text-fg-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** A model's name or a version may break only where it is wider than its whole line: "0.2.0-foundation" is one word, hyphen and all. */
function wholeWords(value: string): React.ReactNode {
  const words = value.split(" ");
  if (words.length < 2 || !/[-/]/.test(value)) return value;
  return words.map((word, i) => (
    <React.Fragment key={i}>{i > 0 && " "}{/[-/]/.test(word) ? <span className="inline-block max-w-full">{word}</span> : word}</React.Fragment>
  ));
}

/** Label and value pairs, one per line. A label can be a `Term`. A value that does not fit beside its label goes under it, whole. */
export function Facts({ rows, className }: { rows: ReadonlyArray<readonly [label: React.ReactNode, value: React.ReactNode]>; className?: string }) {
  return (
    <dl className={cn("divide-y divide-border", className)}>
      {rows.map(([label, value], i) => (
        <div key={typeof label === "string" ? label : i} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-2.5">
          <dt className="text-fg-muted">{label}</dt>
          {/* Words under their label start where it does. Anything else, such as a number with a note under it, ends where the row does. */}
          <dd className={cn("min-w-0 max-w-full break-words font-medium tabular-nums", typeof value !== "string" && "grow text-end")}>{typeof value === "string" ? wholeWords(value) : value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Lines in the place of what is on its way. `patient`: it may well take long, and what is said of that stands elsewhere.
 * `unsaid`: something else tells a screen reader of this wait, and it is not to hear of it twice.
 */
export function Waiting({ label, patient, unsaid }: { label: string; patient?: boolean; unsaid?: boolean }) {
  return (
    <div role={unsaid ? undefined : "status"} className="space-y-3">
      {["92%", "100%", "64%"].map((width) => <div key={width} className="waiting h-4" style={{ width }} />)}
      <WaitingWords label={label} patient={patient} />
    </div>
  );
}
