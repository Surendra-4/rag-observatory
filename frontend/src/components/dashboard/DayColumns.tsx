"use client";

import * as React from "react";
import { useChoice, usePointed } from "@/components/charts/hooks";
import { along, linearAxis } from "@/components/charts/scales";
import { Figure } from "@/components/ui/Figure";
import { moveTo } from "@/components/ui/keys";
import { cn } from "@/lib/utils/cn";
import { formatNumber } from "@/lib/utils/format";

/** "2026-12-01" → "1 December", in the reader's own language. The server's days are days in UTC. */
export const dayName = (day: string, month: "long" | "short" = "long"): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month, timeZone: "UTC" });

/** A day whose number the server does not give. */
const LOW = "h-[2px] bg-border-strong/60 forced-colors:bg-[GrayText]";

/** One day: as tall as its number, and a low grey mark where the server does not give one. */
function Column({ count, most, lit, className }: { count: number | null; most: number; /** The day that the words under the chart are about: the one in coral. */ lit?: boolean; className?: string }) {
  if (count === 0) return null;
  return (
    <span
      aria-hidden="true" style={count === null ? undefined : { height: `${(count / most) * 100}%` }}
      className={cn("absolute inset-x-[max(12%,0.75px)] bottom-0 mx-auto max-w-3.5", count === null && !lit ? LOW : cn(count === null ? "h-[2px]" : "min-h-[2px]", lit ? "bg-accent forced-colors:bg-[Highlight]" : "bg-ink forced-colors:bg-[CanvasText]"), className)}
    />
  );
}

/** A count for each day, small and without an axis: whether it goes up or down. `most` is as high as it goes: the same for all that stand under each other, so that they can be compared by eye. For the eye only. */
export function Trend({ counts, most, className }: { counts: readonly (number | null)[]; most: number; className?: string }) {
  return (
    <span aria-hidden="true" dir="ltr" className={cn("flex h-7 border-b border-border", className)}>
      {counts.map((count, i) => <span key={i} className="relative min-w-0 flex-1"><Column count={count} most={most} className="!max-w-1.5" /></span>)}
    </span>
  );
}

/** The key to the low grey marks, once for all the columns under it. */
export const LowMark = ({ className }: { className?: string }) => (
  <p className={cn("flex items-center gap-2 text-sm text-fg-muted", className)}>
    <span aria-hidden="true" className={cn("w-3 shrink-0", LOW)} />A day with fewer than 3 accounts
  </p>
);

/** From this far on, a finger that went down on a chart is reading along it and not pressing one column. */
const SLIDES = 8;

/**
 * A finger has no hover, and on a phone a column is far narrower than one: slid across the chart, it reads the days one after
 * the other, and the last one stays chosen. Gives the day under the finger while it slides, and the handlers for what the
 * columns stand in. A mouse points by hovering already.
 */
function useSlide(days: readonly string[], choose: (day: string) => void) {
  const [slid, setSlid] = React.useState<string | null>(null);
  const finger = React.useRef<{ from: number; day: string | null } | null>(null);
  /** The press that ends a slide is not one on the column it began on. */
  const swallow = React.useRef(false);
  const end = (take: boolean) => {
    const day = finger.current?.day;
    finger.current = null;
    if (!day) return;
    setSlid(null);
    if (take) {
      swallow.current = true;
      choose(day);
    }
  };
  const slide: React.DOMAttributes<HTMLElement> = {
    onPointerDown: (e) => {
      swallow.current = false;
      finger.current = e.pointerType === "mouse" ? null : { from: e.clientX, day: null };
    },
    onPointerMove: (e) => {
      const held = finger.current;
      if (!held || (!held.day && Math.abs(e.clientX - held.from) < SLIDES)) return;
      const { left, width } = e.currentTarget.getBoundingClientRect();
      held.day = days[Math.min(days.length - 1, Math.max(0, Math.floor(((e.clientX - left) / width) * days.length)))];
      setSlid(held.day);
    },
    onPointerUp: () => end(true),
    onPointerCancel: () => end(false), // the page took the finger, to scroll
    onClickCapture: (e) => {
      if (!swallow.current) return;
      swallow.current = false;
      e.stopPropagation();
    },
  };
  return [slid, slide] as const;
}

/** A count for each day, the oldest first. A day can be pointed at, pressed, slid to with a finger, or reached with the arrow keys, and the caption then says it in words. */
export function DayColumns({ label, days, counts, say, name = dayName, step = "day", summary: told, top = 0, mark }: {
  /** What is counted, for people who cannot see where the chart stands. */
  label: string;
  days: readonly string[];
  counts: readonly (number | null)[];
  /** A number of them in words: "5 accounts". Null: the server does not give it. */
  say: (count: number | null) => string;
  /** How a column is named where it is not a day, such as an hour. "short" is for the two ends of the axis. */
  name?: (item: string, month?: "long" | "short") => string;
  /** What one column stands for, in the words about the arrow keys and about the most. */
  step?: string;
  /** In place of the sentence about the most. */
  summary?: string;
  /** The axis reaches at least this far: charts that are to be compared take the same. */
  top?: number;
  /** A line across the chart, such as a budget, with its name. The axis reaches it. */
  mark?: { at: number; name: string };
}) {
  const last = days.length - 1;
  const most = Math.max(...counts.map((count) => count ?? 0));
  const reach = Math.max(most, top, mark?.at ?? 0);
  // Fewer steps than four where the numbers are smaller than that: a count has no halves.
  const axis = linearAxis(0, reach, Math.min(4, Math.max(1, reach)));
  const best = counts.lastIndexOf(most);
  const words = days.map((day, i) => `${name(day)}: ${say(counts[i])}.`);
  const summary = told ?? `The most on one ${step}: ${say(most)}, on ${name(days[best])}.`;
  // The numbers at the side need more room once they have a thousand in them.
  const beside = formatNumber(axis.to).length > 3 ? "ms-12" : "ms-9";
  const [chosen, press] = useChoice();
  const [pointed, pointing] = usePointed();
  /** Where the Tab key enters the chart. From there the arrow keys go on. */
  const [stop, setStop] = React.useState(days[last]);
  const enters = days.includes(stop) ? stop : days[last];
  const [slid, slide] = useSlide(days, (day) => { if (day !== chosen) press(day); });
  const active = days.indexOf(slid ?? pointed ?? chosen ?? "");
  const spokenOf = active < 0 ? best : active;
  const move = (e: React.KeyboardEvent<HTMLElement>) => {
    const to = moveTo(e, days.indexOf(pointed ?? enters), days.length, "x");
    if (to === null) return;
    e.preventDefault();
    setStop(days[to]);
    e.currentTarget.querySelector<HTMLElement>(`[data-item="${days[to]}"]`)?.focus();
  };
  return (
    // On a phone the longest caption takes two lines: with room for both, nothing under it moves.
    <Figure caption={active < 0 ? summary : words[active]} className="max-sm:[&>figcaption]:min-h-[3.25rem]">
      <div role="group" aria-label={`${label}. The arrow keys go from one ${step} to the next.`} dir="ltr" onKeyDown={move} {...pointing} className={cn("relative mt-5 h-44 touch-pan-y", beside)}>
        {axis.ticks.map((tick) => (
          <span key={tick} aria-hidden="true" style={{ bottom: `${along(axis, tick) * 100}%` }} className={cn("absolute inset-x-0 border-t", tick ? "border-border" : "border-border-strong")}>
            <span className="absolute -left-2 -translate-x-full -translate-y-1/2 text-[0.8125rem] tabular-nums text-fg-muted">{formatNumber(tick)}</span>
          </span>
        ))}
        <div className="absolute inset-0 flex" {...slide}>
          {days.map((day, i) => (
            <button
              key={day} type="button" data-item={day} aria-label={words[i]} aria-pressed={day === chosen} tabIndex={day === enters ? 0 : -1} onClick={() => press(day)}
              className="relative min-w-0 flex-1 rounded-sm"
            >
              <Column count={counts[i]} most={axis.to} lit={i === spokenOf} className="transition-colors duration-150" />
            </button>
          ))}
        </div>
        {mark && (
          <span aria-hidden="true" style={{ bottom: `${along(axis, mark.at) * 100}%` }} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-fg">
            <span className="absolute right-0 -translate-y-full text-[0.8125rem] text-fg-muted">{mark.name}</span>
          </span>
        )}
      </div>
      <div aria-hidden="true" dir="ltr" className={cn("mt-1.5 flex justify-between text-[0.8125rem] text-fg-muted", beside)}>
        <span>{name(days[0], "short")}</span><span>{name(days[last], "short")}</span>
      </div>
    </Figure>
  );
}
