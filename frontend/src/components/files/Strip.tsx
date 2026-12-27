"use client";

import * as React from "react";
import type { DocumentPassage } from "@/lib/api/study";
import { formatNumber } from "@/lib/utils/format";

/** Its measures, in pixels. The chosen passage stands out above and below, so that it is found where it is a hair wide. */
const [TOP, TALL, OUT] = [8, 44, 6];
const TICK = 7;
/** Room for the numbers of the pages under it. */
const PAGES = 26;
/** How wide it is drawn before its room is known. */
const AT_FIRST = 1000;

/** The width of an element, kept up to date. */
function useWidth(element: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = React.useState(AT_FIRST);
  React.useLayoutEffect(() => {
    const box = element.current;
    if (!box) return;
    const look = () => setWidth(box.clientWidth || AT_FIRST);
    look();
    const observer = new ResizeObserver(look);
    observer.observe(box);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

/** In which of the stretches that begin at `starts` a point lies. */
function stretchAt(starts: readonly number[], x: number): number {
  let [low, high] = [0, starts.length - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= x) low = middle; else high = middle - 1;
  }
  return low;
}

/** Where a new page of the file begins, and those whose number has room under the strip. */
function pagesOf(passages: readonly DocumentPassage[], starts: readonly number[], name: string) {
  const pages: Array<{ x: number; label: string | null }> = [];
  let free = -1;
  passages.forEach(({ page_number: page }, i) => {
    if (page === null || (i > 0 && passages[i - 1].page_number === page)) return;
    const x = starts[i];
    const label = pages.length ? formatNumber(page) : `${name} ${formatNumber(page)}`;
    const fits = x > free;
    if (fits) free = x + 7 * label.length + 14;
    pages.push({ x, label: fits ? label : null });
  });
  return pages;
}

/**
 * A file as one strip, divided into its passages true to scale. It is pressed or drawn along to choose one of them, and the
 * arrow keys, Home and End do the same. What is left of the file after the `passages` is drawn in one piece.
 */
export function Strip({ passages, count, characters, paged, chosen, onChoose, onPoint, pageName, describe }: {
  passages: readonly DocumentPassage[];
  /** How many the file has. */
  count: number;
  /** Of all of them together. */
  characters: number;
  /** It has more than one page: the numbers of these have their room before the passages are there. */
  paged: boolean;
  chosen: number;
  onChoose: (passage: number) => void;
  /** The one under the pointer. */
  onPoint: (passage: number | null) => void;
  /** What the pages of this file are called. */
  pageName: string;
  /** The passage in words, for a screen reader. */
  describe: (passage: number) => string;
}) {
  const box = React.useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [pointed, setPointed] = React.useState<number | null>(null);
  const rough = React.useId();

  const drawn = React.useMemo(() => {
    const known = passages.reduce((n, { chars }) => n + chars, 0);
    const scale = (width - 1) / (Math.max(known, characters) || 1);
    const starts: number[] = [];
    let x = 0.5;
    for (const { chars } of passages) {
      starts.push(x);
      x += chars * scale;
    }
    return { starts, end: passages.length < count ? x : width - 0.5, pages: pagesOf(passages, starts, pageName) };
  }, [passages, count, characters, width, pageName]);
  const { starts, end, pages } = drawn;

  const each = (end - 0.5) / Math.max(1, passages.length);
  const from = (i: number) => starts[i];
  const wide = (i: number) => (starts[i + 1] ?? end) - starts[i];
  const height = TOP + TALL + (pages.length > 1 || (paged && !passages.length) ? PAGES : OUT + 2);
  const last = passages.length - 1;
  const several = count > 1 && last > 0;

  const point = (i: number | null) => {
    if (i === pointed) return;
    setPointed(i);
    onPoint(i);
  };
  const under = (e: React.PointerEvent) => stretchAt(starts, e.clientX - box.current!.getBoundingClientRect().left);
  const choose = (i: number) => { if (i !== chosen) onChoose(i); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const to = { ArrowRight: chosen + 1, ArrowUp: chosen + 1, ArrowLeft: chosen - 1, ArrowDown: chosen - 1, PageUp: chosen + 10, PageDown: chosen - 10, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    choose(Math.min(last, Math.max(0, to)));
  };

  return (
    <div
      ref={box}
      {...(several && {
        role: "slider", tabIndex: 0, "aria-label": "Passage", "aria-valuemin": 1, "aria-valuemax": last + 1, "aria-valuenow": chosen + 1, "aria-valuetext": describe(chosen), onKeyDown,
        onPointerDown: (e: React.PointerEvent) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          choose(under(e));
        },
        onPointerMove: (e: React.PointerEvent) => {
          if (e.pointerType !== "touch") point(under(e));
          if (e.currentTarget.hasPointerCapture?.(e.pointerId)) choose(under(e));
        },
        onPointerLeave: () => point(null),
      })}
      className={several ? "cursor-pointer touch-pan-y select-none rounded" : undefined}
    >
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full overflow-visible">
        <defs>
          <pattern id={rough} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V6" className="stroke-border-strong" strokeWidth="1" /></pattern>
        </defs>
        <rect x="0.5" y={TOP} width={width - 1} height={TALL} className="fill-surface" />
        {end < width - 1 && <rect x={end} y={TOP} width={width - 0.5 - end} height={TALL} fill={`url(#${rough})`} opacity="0.5" />}
        {pointed !== null && pointed !== chosen && pointed <= last && <rect x={from(pointed)} y={TOP} width={Math.max(2, wide(pointed))} height={TALL} className="fill-accent-soft" />}
        {/* Where they are close together the lines are finer, or the strip would be black. */}
        <path d={starts.slice(1).map((x) => `M${x.toFixed(2)} ${TOP}v${TALL}`).join("")} className="stroke-ink" strokeWidth={each > 5 ? 1 : 0.5} opacity={each > 2 ? 1 : 0.6} />
        <rect x="0.5" y={TOP} width={width - 1} height={TALL} className="fill-none stroke-ink" strokeWidth="1" />
        {passages.map((p, i) => {
          const number = formatNumber(i + 1);
          if (i === chosen || wide(i) < 9 * number.length + 12) return null;
          return <text key={p.chunk_id} x={from(i) + wide(i) / 2} y={TOP + TALL / 2 + 6} textAnchor="middle" fontSize="16" className="fill-fg-muted font-display lining-nums">{number}</text>;
        })}
        {chosen <= last && (
          <>
            <rect x={from(chosen) - 0.5 - Math.max(0, (3 - wide(chosen)) / 2)} y={TOP - OUT} width={Math.max(3, wide(chosen) + 1)} height={TALL + 2 * OUT} className="fill-accent" />
            {wide(chosen) >= 9 * formatNumber(chosen + 1).length + 12 && (
              <text x={from(chosen) + wide(chosen) / 2} y={TOP + TALL / 2 + 6} textAnchor="middle" fontSize="17" className="fill-accent-fg font-display lining-nums">{formatNumber(chosen + 1)}</text>
            )}
          </>
        )}
        {pages.length > 1 && pages.map(({ x, label }, i) => (
          <React.Fragment key={i}>
            {(label || each > 3) && <path d={`M${x.toFixed(2)} ${TOP + TALL}v${TICK}`} className="stroke-ink" strokeWidth="1" opacity={label ? 1 : 0.4} />}
            {label && <text x={x + (i ? 3 : 4)} y={TOP + TALL + 18} fontSize="12.5" className="fill-fg-muted">{label}</text>}
          </React.Fragment>
        ))}
      </svg>
    </div>
  );
}
