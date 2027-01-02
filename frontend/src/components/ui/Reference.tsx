import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils/cn";

interface MarkProps {
  n: number;
  /** The superscript for running text. */
  sup?: boolean;
  /** Its source is the one on show. */
  lit?: boolean;
  /** Its source was sent to the chat model, and the answer does not name it. */
  uncited?: boolean;
  href?: string;
  onClick?: (event: React.MouseEvent) => void;
  /** Its name to a screen reader. */
  label?: string;
  /** For what names it from elsewhere: the words then count for that name, and are not read again here. */
  labelId?: string;
  className?: string;
}

const SQUARE = "inline-grid h-[1.125rem] min-w-[1.125rem] place-items-center rounded-[5px] px-0.5 align-[0.12em] text-[0.71875rem]";
const RAISED = "relative -top-[0.42em] ms-px inline-block rounded-[3px] align-baseline text-[0.78125rem]";

function Mark({ n, sup, lit, uncited, href, onClick, label = `Source ${n}`, labelId, className }: MarkProps) {
  const presses = !!href || !!onClick;
  const look = cn(
    "shrink-0 font-sans font-semibold not-italic leading-none lining-nums tabular-nums transition-colors duration-150",
    sup
      // One that can be pressed stands on a tint with a fine line round it at rest, and fills when it is pointed at.
      ? cn(RAISED, lit ? "bg-accent px-[3px] py-px text-accent-fg" : presses ? "bg-accent-soft px-[3px] py-px text-accent-text ring-1 ring-inset ring-accent/40 hover:bg-accent hover:text-accent-fg" : "px-px text-accent-text")
      : cn(SQUARE, uncited ? "border border-border-strong text-fg-muted" : cn("bg-accent text-accent-fg", presses && "hover:bg-accent-strong"), lit && "outline outline-1 outline-offset-2 outline-accent"),
    // Room around it for a thumb, about 40px high. The raised number is smaller than the square, so it takes more on every side.
    presses && cn("relative before:absolute", sup ? "before:-inset-x-2.5 before:-inset-y-3.5" : "before:-inset-x-1.5 before:-inset-y-3"), className,
  );
  if (href) return <Link href={href} onClick={onClick} aria-label={label} className={look}>{n}</Link>;
  if (onClick) return <button type="button" onClick={onClick} aria-label={label} aria-pressed={lit} className={look}>{n}</button>;
  return <span className={look}><span id={labelId} className="sr-only" aria-hidden={labelId ? true : undefined}>{label}</span><span aria-hidden="true">{n}</span></span>;
}

/**
 * The number of a source in a text: a small coral square with the number in white, or with `sup` a superscript, as in the
 * answer itself. It goes right after a word, without a space, and never begins a line. With `onClick` or `href` it can be
 * pressed.
 */
export function RefMark({ className, ...mark }: MarkProps) {
  return <span className="ref-mark"><Mark {...mark} className={cn(!mark.sup && "ms-[3px]", className)} /></span>;
}

const LayoutContext = React.createContext<"list" | "row">("list");

/**
 * The sources of an answer, set like the references of a paper, between fine rules: `list` is one to a line, `row` up to
 * three beside each other, as under an answer, and on a phone under each other. One or two have the whole width, so that no title
 * is cut short beside an empty column.
 */
export function References({ label = "Sources", layout = "list", className, children }: { label?: string; layout?: "list" | "row"; className?: string; children: React.ReactNode }) {
  return (
    <ol aria-label={label} className={cn(layout === "row" ? "border-y border-border max-sm:divide-y max-sm:divide-border sm:grid sm:grid-cols-3 sm:gap-y-2 sm:py-2 sm:has-[>:nth-child(2):last-child]:grid-cols-2 sm:has-[>:only-child]:grid-cols-1" : "divide-y divide-border", className)}>
      <LayoutContext.Provider value={layout}>{children}</LayoutContext.Provider>
    </ol>
  );
}

/** What is pressed is the title, and its reach is the whole line. The passage under it stays free to be selected. */
const TITLE = "max-w-full text-start italic underline decoration-accent/50 decoration-1 underline-offset-4 after:absolute after:inset-0 after:rounded hover:decoration-accent hover:decoration-2 focus-visible:outline-none focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-accent";

/** The one on show lies on the tint of what is chosen, a little wider than its words. */
const LIT = "before:absolute before:-inset-x-2 before:inset-y-0 before:-z-10 before:rounded before:bg-accent-soft";

/**
 * One source: its number, the file's title in Castoro italic, where in the file, and, where they are given, the cited words
 * on the tint of evidence with what stands around them. It goes in `References`.
 */
export function Reference({ n, title, place, before, quote, after, lit, uncited, id, href, onOpen, aside, asked, className, children }: {
  n: number;
  /** The file's title or name. */
  title: React.ReactNode;
  /** "passage 57", "page 12". */
  place?: React.ReactNode;
  before?: React.ReactNode;
  /** The cited words. */
  quote?: React.ReactNode;
  after?: React.ReactNode;
  /** It is the one on show. */
  lit?: boolean;
  /** It was sent to the chat model, and the answer does not name it. */
  uncited?: boolean;
  id?: string;
  /** Opens the source: all of its line can then be pressed. */
  href?: string;
  onOpen?: () => void;
  /** At the end of its line, after the place: a chevron, a button. */
  aside?: React.ReactNode;
  /** The reader asked to see this one: it says so to a screen reader, and can be given the focus. */
  asked?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const row = React.useContext(LayoutContext) === "row";
  const own = React.useId();
  const presses = !!href || !!onOpen;
  // What is pressed is the title, and it is named by all that its line shows: "Source 2 Apollo 11 Mission Report passage 6".
  // Files are often named twice among the sources of one answer.
  const name = presses ? { id: `${own}title`, "aria-labelledby": `${own}number ${own}title${place ? ` ${own}place` : ""}` } : {};
  const press = cn(TITLE, row && "block truncate", lit && "text-accent-text");
  return (
    <li
      id={id} aria-current={asked || undefined} tabIndex={asked ? -1 : undefined}
      // Between two that stand beside each other there is an upright line; the first of each three has none.
      className={cn("isolate min-w-0", row ? "sm:border-s sm:border-border sm:ps-2.5 sm:[&:nth-child(3n+1)]:border-s-0 sm:[&:nth-child(3n+1)]:ps-0" : "py-1.5 first:pt-0 last:pb-0", className)}
    >
      <div className={cn("relative flex min-w-0 py-1", row ? "gap-x-2 max-sm:py-2.5 sm:me-1" : "gap-x-2.5", lit && cn(LIT, row && "sm:before:end-0"))}>
        <Mark n={n} uncited={uncited} labelId={presses ? `${own}number` : undefined} className="mt-[0.1875rem]" />
        <div className={cn("flex min-w-0 flex-1 gap-x-2", row ? "max-sm:items-baseline max-sm:justify-between sm:flex-col" : "flex-wrap items-baseline justify-between")}>
          <cite className={cn("min-w-0 font-display italic leading-6", row ? "max-w-full truncate text-[0.96875rem]" : "break-words text-base", uncited && "text-fg-muted")}>
            {href ? <Link {...name} href={href} aria-current={lit || undefined} className={press}>{title}</Link>
              : onOpen ? <button {...name} type="button" onClick={onOpen} aria-pressed={lit} className={press}>{title}</button> : title}
          </cite>
          {place && <span id={presses ? `${own}place` : undefined} aria-hidden={presses || undefined} className="shrink-0 text-sm leading-5 tabular-nums text-fg-muted">{place}</span>}
        </div>
        {aside && <div className="relative z-[1] flex min-h-6 shrink-0 items-center">{aside}</div>}
      </div>
      {(before || quote || after) && (
        <p dir="auto" className="mt-1 max-w-[62ch] text-pretty break-words ps-7 text-[0.9375rem] leading-relaxed text-fg-muted">
          {before}{quote && <mark className="marked">{quote}</mark>}{after}
        </p>
      )}
      {children && <div className="mt-2 ps-7">{children}</div>}
    </li>
  );
}
