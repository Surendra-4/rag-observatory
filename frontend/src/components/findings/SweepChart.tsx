"use client";

import * as React from "react";
import { itemOf, useChoice, useWidth } from "@/components/charts/hooks";
import { MarkPaths } from "@/components/charts/MarkPaths";
import { Sentence } from "@/components/charts/Sentence";
import { arrowStep, moveTo } from "@/components/ui/keys";
import { WhenNear } from "@/components/ui/WhenNear";
import type { Sweep } from "@/lib/findings/types";
import { headed } from "@/lib/findings/units";
import { cn } from "@/lib/utils/cn";
import { LineSample, LookMark } from "./LookMark";
import { markInk, markShape, type Look } from "./looks";
import { COLUMN, HEIGHT, ROW, TYPE, besideThePlot, drawingOf, fitting, lineInWords, marksOn, namesBeside, nearest, roomOf, tagAt, wereTried, type Drawing, type Point } from "./sweep";
import { SweepTable } from "./SweepTable";

/** The width of the plot for the first drawing, before the page has said how much room there is: little, so that no two numbers and no two marks touch on any screen. */
const LEAST = 240;

type Props = { sweep: Sweep; looks: readonly Look[]; about?: number; among?: readonly Sweep[] };

/**
 * What one or more measures did as one setting was changed. The table with the same numbers is on the page from the start,
 * closed, and takes the place of the chart at a press. `about` is the line that the chart is about, which its look puts in
 * the one colour. `among` are the charts around it, of which those that it can be compared with have its scale. What the
 * server sent stands until someone comes near the drawing, or opens the table: the marks of three charts would hold up the page.
 */
export function SweepChart({ sweep, looks, about, among }: Props) {
  return (
    <div className="relative [container-type:inline-size]">
      {/* It leaves the end of its line to the words that open the table. */}
      <p className="pe-[7.75rem] text-sm text-fg-muted">{headed(sweep.y.label, sweep.y.unit)}</p>
      <AsTable><WhenNear><SweepTable sweep={sweep} /></WhenNear></AsTable>
      <div className="peer-open:hidden"><WhenNear><Plot sweep={sweep} looks={looks} about={about} among={among} /></WhenNear></div>
    </div>
  );
}

/** What opens the table, at the end of the first line of the chart. The browser opens it by itself, also before the scripts run. */
function AsTable({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const look = React.useCallback((table: HTMLDetailsElement | null) => { if (table) setOpen(table.open); }, []);
  return (
    <details ref={look} onToggle={(e) => setOpen(e.currentTarget.open)} className="peer">
      <summary className="link absolute end-0 top-0 text-sm before:absolute before:-inset-x-2 before:-inset-y-3">{open ? "Show as a chart" : "Show as a table"}</summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

/** Beside the plot stand the names of the lines, where there is room for them and each is level with its line. */
const ROOM = { names: "mr-4 [@container(min-width:36rem)]:mr-[var(--names)]", none: "mr-4" };

const percent = (part: number): string => `${part * 100}%`;

function Plot({ sweep, looks, about, among }: Props) {
  const drawing = React.useMemo(() => drawingOf(sweep, among, about), [sweep, among, about]);
  const { up, lines, usual, first } = drawing;
  const names = React.useMemo(() => namesBeside(lines), [lines]);
  const room = names ? ROOM.names : ROOM.none;
  const points = React.useMemo(() => lines.flatMap((line) => line.points), [lines]);
  const [chosen, press] = useChoice();
  const [pointed, setPointed] = React.useState<string | null>(null);
  /** Where the Tab key enters the chart. From there the arrow keys go on. */
  const [stop, setStop] = React.useState(first.id);
  const [ref, width] = useWidth();

  const picked = points.find(({ id }) => id === (pointed ?? chosen));
  const active = picked ?? first;
  const tag = picked && tagAt(picked, points, width);
  const under = (e: React.MouseEvent<HTMLElement>) => {
    const { left, top, width } = e.currentTarget.getBoundingClientRect();
    return nearest(points, e.clientX - left, e.clientY - top, width).id;
  };
  const move = (e: React.KeyboardEvent<HTMLElement>) => {
    const to = beside(e, lines, itemOf(e));
    if (!to) return;
    e.preventDefault();
    e.currentTarget.querySelector<HTMLElement>(`[data-item="${to}"]`)?.focus();
  };
  const sides = { marginLeft: Math.max(...up.map(({ text }) => roomOf({ name: text }).width)) + 16, "--names": `${besideThePlot(lines)}px` } as React.CSSProperties;
  return (
    <>
      <ul className="sr-only">{sweep.series.map((series) => <li key={series.name}>{lineInWords(sweep, series)}</li>)}</ul>
      {/* Where the names have no room at the ends of the lines. */}
      <ul aria-hidden="true" className={cn("mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm", names && "[@container(min-width:36rem)]:hidden")}>
        {lines.map(({ name, term }, i) => (
          <li key={name} className="flex items-center gap-1.5"><LineSample look={looks[i]} /><span className={cn("font-medium", i === about && "font-semibold text-accent-text")}>{name}</span>{term && <span className="text-fg-muted">{term}</span>}</li>
        ))}
      </ul>
      <div
        ref={ref} role="group" aria-label="The points of the chart. The arrow keys go from one to the next." dir="ltr"
        style={{ ...sides, height: HEIGHT }} className={cn(room, "relative mb-7 touch-pan-y", usual ? "mt-9" : "mt-5")}
        onPointerMove={(e) => setPointed(under(e))} onPointerLeave={() => setPointed(null)}
        // A press on the plot is for the point nearest to it; one from the keyboard comes from the point itself.
        onClick={(e) => press(itemOf(e) ?? under(e))}
        onFocus={(e) => { const item = itemOf(e); setPointed(item); if (item) setStop(item); }} onBlur={() => setPointed(null)} onKeyDown={move}
      >
        <Lines drawing={drawing} looks={looks} about={about} names={names} width={width || LEAST} active={active} picked={!!picked} />
        {points.map(({ id, x, y, words }) => (
          <button
            key={id} type="button" data-item={id} aria-label={words} aria-pressed={id === chosen} tabIndex={id === stop ? 0 : -1}
            className="pointer-events-none absolute -ml-3.5 -mt-3.5 h-7 w-7 rounded-full" style={{ left: percent(x), top: y }}
          />
        ))}
        {tag && (
          <span aria-hidden="true" className="pointer-events-none absolute z-[1] -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-ink px-2 text-sm font-semibold leading-6 text-ink-fg tabular-nums" style={{ left: tag.x, top: tag.y }}>
            {active.value}
          </span>
        )}
      </div>
      <p style={sides} className={cn(room, "text-right text-sm text-fg-muted")}>{headed(sweep.x.label, sweep.x.unit)}{sweep.x.log && !wereTried(sweep) && ", on a logarithmic scale"}</p>
      <Sentence all={points.map(({ words }) => `${words}.`)}>{`${active.words}.`}</Sentence>
    </>
  );
}

/** The point that a key goes to from another: along its line, or to the line above it or below it. */
function beside(e: React.KeyboardEvent<HTMLElement>, lines: Drawing["lines"], from: string | null): string | null {
  const line = lines.find(({ points }) => points.some(({ id }) => id === from));
  if (!line) return null;
  const at = line.points.findIndex(({ id }) => id === from);
  const next = moveTo(e, at, line.points.length, "x");
  if (next !== null) return line.points[next].id;
  const way = arrowStep(e, "y");
  const { x } = line.points[at];
  const near = (points: readonly Point[]) => points.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
  const stacked = lines.map(({ points }) => near(points)).sort((a, b) => a.y - b.y);
  return way ? stacked[stacked.findIndex(({ id }) => id === from) + way]?.id ?? null : null;
}

const LINE = "rgb(var(--border))";
const STRONG = "rgb(var(--border-strong))";

type LinesProps = {
  drawing: Drawing;
  looks: readonly Look[];
  about?: number;
  /** The tops of the names, if they stand beside the plot. */
  names: readonly number[] | null;
  width: number;
  active: Point;
  picked: boolean;
};

function Lines({ drawing: { across, up, lines, usual }, looks, about, names, width, active, picked }: LinesProps) {
  const written = fitting(across, width, usual && usual.value);
  const { size, aside } = React.useMemo(() => marksOn(lines, width), [lines, width]);
  const mine = lines.findIndex(({ points }) => points.includes(active));
  // The line that is pointed at lies on top, and the others step back. Before that it is the one the chart is about.
  const top = picked ? mine : about;
  const order = lines.map((_, l) => l).sort((a, b) => Number(a === top) - Number(b === top));
  return (
    <div aria-hidden="true">
      <svg fontSize={TYPE} fontWeight={500} fill="rgb(var(--fg-muted))" className="pointer-events-none absolute inset-0 h-full w-full overflow-visible tabular-nums">
        {up.map(({ value, at, text }) => (
          <React.Fragment key={value}>
            <line x1={-8} x2="100%" y1={at} y2={at} stroke={value === 0 ? STRONG : LINE} />
            <text x={-16} y={at} textAnchor="end" dominantBaseline="central">{text}</text>
          </React.Fragment>
        ))}
        <line x1={-8} x2="100%" y1={HEIGHT} y2={HEIGHT} stroke={STRONG} />
        {across.map(({ value, at, text }) => (
          <React.Fragment key={value}>
            <line x1={percent(at)} x2={percent(at)} y1={HEIGHT} y2={HEIGHT + 5} stroke={STRONG} />
            {written.includes(value) && <text x={percent(at)} y={HEIGHT + 21} textAnchor="middle" fill={value === usual?.value ? "rgb(var(--fg))" : undefined} fontWeight={value === usual?.value ? 700 : undefined}>{text}</text>}
          </React.Fragment>
        ))}
        {usual && (
          <>
            <line x1={percent(usual.at)} x2={percent(usual.at)} y1={-6} y2={HEIGHT} stroke="rgb(var(--fg-muted))" strokeWidth={1.5} strokeDasharray="6 4" />
            <text x={percent(usual.at)} y={-14} textAnchor={usual.at < 0.1 ? "start" : usual.at > 0.9 ? "end" : "middle"} fill="rgb(var(--fg))" fontWeight={600}>By default</text>
          </>
        )}
        {picked && <line x1={percent(active.x)} x2={percent(active.x)} y1={0} y2={HEIGHT} stroke={STRONG} />}
        {/* All the marks lie over all the lines, so that where they stand side by side no edge hides the next. */}
        {(["lines", "marks"] as const).map((part) => order.map((l) => {
          const [{ name, points }, look] = [lines[l], looks[l]];
          return (
            <g key={`${part} ${name}`} opacity={picked && l !== mine ? 0.3 : 1} className="transition-opacity duration-150">
              {part === "lines" && (
                <g stroke={look.color} strokeWidth={l === about ? 2.25 : 1.5} strokeLinecap="round" strokeDasharray={look.dash}>
                  {points.slice(1).map((to, i) => <line key={to.id} x1={percent(points[i].x)} y1={points[i].y} x2={percent(to.x)} y2={to.y} />)}
                </g>
              )}
              {points.map(({ id, x, y }) => (
                <svg key={id} x={percent(x)} y={y} overflow="visible">
                  <g data-mark={part === "marks" ? id : undefined} color={look.color} transform={`translate(${aside.get(id)!.toFixed(1)} 0) scale(${((l === about ? 0.66 : 0.54) * (id === active.id ? 1 : size)).toFixed(3)})`} strokeLinejoin="round">
                    {part === "lines" ? <path d={markShape(look.mark)} fill="rgb(var(--bg))" stroke="rgb(var(--bg))" strokeWidth={7} /> : <MarkPaths shape={markShape(look.mark)} ink={markInk(look.mark)} />}
                  </g>
                  {part === "marks" && id === active.id && <circle cx={aside.get(id)!.toFixed(1)} r={11} fill="none" stroke={picked ? "rgb(var(--fg))" : STRONG} strokeWidth={1.5} />}
                </svg>
              ))}
            </g>
          );
        }))}
      </svg>
      {names && lines.map(({ name, term }, l) => (
        <p
          key={name} className="pointer-events-none absolute hidden gap-1.5 [@container(min-width:36rem)]:flex"
          style={{ left: `calc(100% + ${COLUMN}px)`, top: names[l], width: besideThePlot(lines) - COLUMN, fontSize: TYPE, lineHeight: `${ROW}px` }}
        >
          <LookMark look={looks[l]} className="mt-[3.5px] text-[10px]" />
          <span className="min-w-0 break-words"><span className={cn("font-medium", l === about && "font-semibold text-accent-text")}>{name}</span>{term && <span className="text-fg-muted"> {term}</span>}</span>
        </p>
      ))}
    </div>
  );
}
