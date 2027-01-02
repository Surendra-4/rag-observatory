"use client";

import * as React from "react";
import Link from "next/link";
import { calm } from "@/lib/utils/calm";
import { cn } from "@/lib/utils/cn";
import { plural } from "@/lib/utils/format";
import { Button } from "./Button";
import { ArrowRightIcon, SortDownIcon, SortIcon, SortUpIcon } from "./icons";

export interface Column {
  label: string;
  /** For numbers: lines them up on the right, and sorts the largest first. */
  right?: boolean;
  /** For dates: sorts the newest first. */
  date?: boolean;
  /** People can sort by it, under this name. */
  sort?: string;
  /** Under the label, where the cells have a second line: what that one says. */
  under?: React.ReactNode;
  /**
   * Left out on a phone, where another cell says the same on its second line, or the page of the row does. Its cells take
   * the class `max-sm:hidden`. Where such a column is the last, the cells of the one that is last then take `max-sm:!pe-1`.
   */
  wideOnly?: boolean;
}

interface Sort {
  by: string;
  /** Largest first, or Z to A. */
  down: boolean;
}

/** Where the columns lie, and the room they are seen in. All of it is measured the way the text runs, which may be from the right. */
function columnsOf(frame: HTMLElement, pinFirst: boolean) {
  const way = getComputedStyle(frame).direction === "rtl" ? -1 : 1;
  const place = (element: Element) => {
    const { left, right } = element.getBoundingClientRect();
    return way === 1 ? { start: left, end: right } : { start: -right, end: -left };
  };
  const columns = [...frame.querySelectorAll("thead th")].filter((heading) => getComputedStyle(heading).display !== "none").map(place);
  const { start, end } = place(frame);
  return pinFirst ? { way, start: columns[0].end, end, columns: columns.slice(1) } : { way, start, end, columns };
}

/** How many columns are out of sight, whole or in part, on the side where the text begins and on the other. */
function useOutOfSight(frame: React.RefObject<HTMLElement | null>, pinFirst: boolean, count: number): { before: number; after: number } {
  const [before, setBefore] = React.useState(0);
  const [after, setAfter] = React.useState(0);
  // Before the first paint, so that what says so moves nothing when it comes.
  React.useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const look = () => {
      const { start, end, columns } = columnsOf(element, pinFirst);
      setBefore(columns.filter((column) => column.start < start - 1).length);
      setAfter(columns.filter((column) => column.end > end + 1).length);
    };
    look();
    const observer = new ResizeObserver(look);
    // New rows can make the table wider while its frame stays as it is, and a column wider while the table does.
    for (const box of [element, ...element.querySelectorAll("table, th")]) observer.observe(box);
    element.addEventListener("scroll", look, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", look);
    };
  }, [frame, pinFirst, count]);
  return { before, after };
}

/** Brings the first column that is not wholly in sight to the front, and after the last one goes back to the first. */
function showMore(frame: HTMLElement, pinFirst: boolean) {
  const behavior = calm() ? "auto" : "smooth";
  const { way, start, end, columns } = columnsOf(frame, pinFirst);
  const next = columns.find((column) => column.end > end + 1);
  if (!next) return frame.scrollTo({ left: 0, behavior });
  const ahead = next.start - start;
  // One that is wider than its room and already at the front is gone through a room at a time.
  frame.scrollBy({ left: way * (ahead > 1 ? ahead : end - start), behavior });
}

/**
 * A heading that has no room for one line takes two, and breaks at the space nearest to its middle. On a phone it may
 * break at every space. One with an arrow always takes two: it is no wider than they are, so the arrow stays beside it.
 */
function inTwo(label: string, withArrow: boolean): React.ReactNode {
  const off = (at: number) => Math.abs(at - label.length / 2);
  const spaces = [...label.matchAll(/ /g)].map(({ index }) => index);
  if (!spaces.length) return label;
  const middle = spaces.reduce((best, at) => (off(at) < off(best) ? at : best));
  const half = cn("whitespace-nowrap", !withArrow && "inline-block max-sm:inline max-sm:whitespace-normal");
  return <span className={cn(withArrow && "w-min")}><span className={half}>{label.slice(0, middle)}</span> <span className={half}>{label.slice(middle + 1)}</span></span>;
}

/**
 * A table set like one in a book: fine rules between the rows, a coral one above, no box and no upright lines. Pass rows as
 * `<tr>` with `<td>`. A row that is a file or a post begins with a `RowTitle`; a cell with a number takes `text-end`, under a
 * heading with `right`. To let people sort it, give columns a `sort` name and pass `sort` and `onSort`; `useSorted` keeps both and puts the rows in order. Where it is wider than
 * its room it scrolls in its own frame: a shade lies on the side with more columns, and a button under it says how many
 * and brings them.
 */
export function DataTable({ head, children, className, compact, minWidth = compact ? "0" : "40rem", caption, regionName, sort, onSort, pinFirst = false }: {
  head: Array<string | Column>;
  children: React.ReactNode;
  className?: string;
  /** For many columns of numbers in a narrow place: closer together, and a long heading may take two lines. */
  compact?: boolean;
  /** Not on a phone: there a table is as narrow as its words let it, so that as many columns as can be are in sight. */
  minWidth?: string;
  /** What the table is, for screen readers. */
  caption?: string;
  /** The name of the frame while it scrolls, where the caption is the name of what already stands around the table. */
  regionName?: string;
  sort?: Sort | null;
  onSort?: (sort: Sort) => void;
  /** Keeps the first column in sight while the rest scrolls sideways. */
  pinFirst?: boolean;
}) {
  const frame = React.useRef<HTMLDivElement>(null);
  const { before, after } = useOutOfSight(frame, pinFirst, head.length);
  const scrolls = before > 0 || after > 0;
  const lastOnAPhone = head.findLastIndex((h) => typeof h === "string" || !h.wideOnly);
  const [said, setSaid] = React.useState("");
  const press = ({ label, right, date, sort: by }: Column) => {
    if (!by) return;
    const down = sort?.by === by ? !sort.down : !!(right || date);
    onSort?.({ by, down });
    const order = date ? (down ? "newest first" : "oldest first") : right ? (down ? "largest first" : "smallest first") : down ? "Z to A" : "A to Z";
    setSaid(`Sorted by ${label}, ${order}.`);
  };
  return (
    <div className={className}>
      <div className="table-frame">
        <div
          // One ground for all of it: a column that stays in place needs one, or the others would show through it. And it is the
          // place of what only a screen reader sees in it: that would otherwise lie outside of it, and make the page wider.
          ref={frame} className="relative overflow-x-auto border-b border-t border-b-border border-t-accent bg-[var(--ground)]" data-under={(pinFirst && before > 0) || undefined}
          {...(scrolls && { tabIndex: 0, role: "region", "aria-label": regionName ?? caption ?? "Table" })}
        >
          {/* Each cell has the line above it. A line of the row would lie under a column that stays in place. */}
          <table className="w-full border-separate border-spacing-0 text-start sm:min-w-[var(--least)]" style={{ "--least": minWidth } as React.CSSProperties}>
            {caption && <caption className="sr-only">{caption}</caption>}
            <thead className="text-sm text-fg-muted">
              <tr className={cn(pinFirst && "[&>:first-child]:sticky [&>:first-child]:start-0 [&>:first-child]:z-[2] [&>:first-child]:bg-[var(--ground)]")}>
                {head.map((h, i) => {
                  const column: Column = typeof h === "string" ? { label: h } : h;
                  const { label, right, under, wideOnly, sort: by } = column;
                  const sorted = by !== undefined && sort?.by === by;
                  const Arrow = !sorted ? SortIcon : sort.down ? SortDownIcon : SortUpIcon;
                  const name = compact ? inTwo(label, by !== undefined && !!onSort) : label;
                  return (
                    <th
                      key={i} scope="col" aria-sort={sorted ? (sort.down ? "descending" : "ascending") : undefined}
                      className={cn("py-2.5 font-semibold first:ps-1 last:pe-1", compact ? "whitespace-normal px-1 align-bottom max-sm:text-xs sm:px-3" : "whitespace-nowrap px-3 sm:px-4", right ? "text-end" : "text-start", wideOnly ? "max-sm:hidden" : i === lastOnAPhone && "max-sm:pe-1")}
                    >
                      <span className={cn("flex min-h-6 items-center gap-2", right && "justify-end")}>
                        {!label ? <span className="sr-only">Actions</span> : by && onSort ? (
                          <button
                            type="button" onClick={() => press(column)}
                            // The arrow is on the inside, so the name stays in line with the numbers under it.
                            className={cn("relative inline-flex items-center gap-1 rounded font-semibold before:absolute before:-inset-x-2 before:-inset-y-3 hover:text-fg", sorted && "text-fg", right ? "flex-row-reverse text-end" : "text-start")}
                          >
                            {name}<Arrow className={cn(!sorted && "opacity-60")} />
                          </button>
                        ) : name}
                      </span>
                      {under && <span className="block font-normal">{under}</span>}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody
              className={cn(
                "[&>tr>*]:border-t [&>tr>*]:border-border [&_td:first-child]:ps-1 [&_td:last-child]:pe-1 [&_td]:py-3",
                compact ? "max-sm:text-sm [&_td]:px-1 sm:[&_td]:px-3" : "[&_td]:px-3 sm:[&_td]:px-4",
                pinFirst && "[&>tr>:first-child]:sticky [&>tr>:first-child]:start-0 [&>tr>:first-child]:z-[1] [&>tr>:first-child]:bg-[var(--ground)]",
              )}
            >
              {children}
            </tbody>
          </table>
          {onSort && <p role="status" className="sr-only">{said}</p>}
        </div>
        {before > 0 && !pinFirst && <span aria-hidden="true" data-more="before" />}
        {after > 0 && <span aria-hidden="true" data-more="after" />}
      </div>
      {scrolls && (
        <div className="mt-1 flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => frame.current && showMore(frame.current, pinFirst)}>
            {after > 0 ? <>{plural(after, "more column")}<ArrowRightIcon /></> : <><ArrowRightIcon className="rotate-180" />Back to the first columns</>}
          </Button>
        </div>
      )}
    </div>
  );
}

type Sortable = string | number | null | undefined;

const nothing = (value: Sortable): value is null | undefined => value == null || Number.isNaN(value);

/**
 * Rows in the order someone chose. `by` gives, for each `sort` name of the table's columns, what to compare:
 * `{ name: (i) => i.name, recall: (i) => i.recall }`. Rows without a value come last either way.
 */
export function useSorted<T, K extends string>(rows: readonly T[], by: Record<K, (row: T) => Sortable>, start?: { by: NoInfer<K>; down?: boolean }) {
  const [sort, setSort] = React.useState<Sort | null>(start ? { by: start.by, down: start.down ?? false } : null);
  const valueOf = sort ? by[sort.by as K] : undefined;
  // Left alone, the heading would say that the rows are in an order that they are not in.
  if (sort && !valueOf) throw new Error(`A table is sorted by “${sort.by}”, and nothing says how to compare that.`);
  const sorted = !sort || !valueOf ? [...rows] : [...rows].sort((a, b) => {
    const [x, y] = [valueOf(a), valueOf(b)];
    if (nothing(x) || nothing(y)) return Number(nothing(x)) - Number(nothing(y));
    const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return sort.down ? -order : order;
  });
  return { rows: sorted, sort, onSort: setSort as (sort: Sort) => void };
}

/** The name of what a row is, a file or a post, in Castoro italic. With `href` or `onClick` it opens it. */
export function RowTitle({ href, onClick, className, children }: { href?: string; onClick?: () => void; className?: string; children: React.ReactNode }) {
  const look = cn("break-words text-start font-display text-[1.0625rem] italic leading-6", className);
  // Underlined at rest, as a link in text is. It answers above and below its words too, for a thumb: with 24px lines, over 44.
  const press = "relative inline-block max-w-full rounded-[2px] underline decoration-accent/50 decoration-1 underline-offset-4 transition-colors before:absolute before:-inset-x-1 before:-inset-y-2.5 hover:text-accent-text hover:decoration-accent hover:decoration-2";
  if (href) return <Link href={href} onClick={onClick} className={cn(look, press)}>{children}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cn(look, press)}>{children}</button>;
  return <span className={look}>{children}</span>;
}
