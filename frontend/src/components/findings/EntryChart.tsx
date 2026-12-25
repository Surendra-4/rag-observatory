import { textWidth } from "@/components/charts/labels";
import type { Bars, Block, Post, Sweep } from "@/lib/findings/types";
import { labelled, print, printerFor } from "@/lib/findings/units";
import { barAbout, CORAL, INK, lineAbout } from "./looks";
import { drawingOf, HEIGHT as FULL_HEIGHT, lineInWords, type Point } from "./sweep";

/** The room for the drawing, in pixels. It is shown at this size, so that its letters are as large as they say. */
const [WIDTH, PLOT] = [264, 88];
/** Above and beside the plot, for a number that stands at its edge. */
const [TOP, SIDE] = [20, 6];
const FOOT = TOP + PLOT;
const [TYPE, VALUE_TYPE] = [12.5, 14];
const RULE = "rgb(var(--border-strong))";

type Drawn = Extract<Block, { type: "sweep" | "bars" | "sets" }>;
const isDrawn = (block: Block): block is Drawn => block.type === "sweep" || block.type === "bars" || block.type === "sets";

/** The chart of a post beside its title in the list: the one that its author picked, else the first. */
export function EntryChart({ post: { chart, sections, results }, className }: { post: Post; className?: string }) {
  const charts = sections.flatMap(({ blocks }) => blocks.filter(isDrawn));
  const block = charts.find(({ of }) => of === chart?.of) ?? charts[0];
  if (!block) return null;
  if (block.type === "sweep") {
    const sweep = results.sweeps[block.of];
    const at = chart?.at === undefined ? undefined : Number(results.facts[chart.at]);
    return <figure className={className}><SmallLines sweep={sweep} about={lineAbout(sweep.series, block.about)} at={at} /><Caption>{said(sweep)}</Caption></figure>;
  }
  const bars = results.bars[block.type === "bars" ? block.of : block.of[0].bars];
  return <figure className={className}><SmallBars bars={bars} about={barAbout(bars, block.about)} /><Caption>{said(bars)}</Caption></figure>;
}

const Caption = ({ children }: { children: string }) => <figcaption className="mt-2 max-w-[16.5rem] text-balance font-display text-[0.9375rem] italic leading-snug text-fg-muted">{children}</figcaption>;

/** What is measured. One word ("Questions") says too little where nothing else is there to read, and then the title of the chart does. */
const said = ({ title, y: { label } }: Pick<Sweep, "title" | "y">): string => (label.includes(" ") ? label : title);

/** The lines of a sweep, with the one it is about in ink, and on that line one point in coral: at the value `at`, else at the one the site starts with, else at its end. */
function SmallLines({ sweep, about, at }: { sweep: Sweep; about: number; at?: number }) {
  const { x, y, usual } = sweep;
  const points = [...sweep.series[about].points].sort((a, b) => a.x - b.x);
  const picked = points.find((point) => point.x === (at ?? usual)) ?? points[points.length - 1];
  const lines = drawingOf(sweep).lines.map((line) => line.points.map((point) => ({ x: SIDE + point.x * (WIDTH - 2 * SIDE), y: TOP + (point.y / FULL_HEIGHT) * PLOT })));
  const mark = lines[about][points.indexOf(picked)];
  const value = printerFor(y.unit, [picked.y])(picked.y);
  const where = labelled(x.label, picked.x, x.unit);
  const tag = freeSpot(mark, textWidth(value, VALUE_TYPE) / 2 + 3, lines);
  const path = (line: readonly { x: number; y: number }[]) => `M${line.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}`;
  return (
    <svg width={WIDTH} height={FOOT + 24} role="img" aria-label={lineInWords(sweep, sweep.series[about])} fontSize={TYPE} className="max-w-full overflow-visible tabular-nums">
      <path d={`M0 ${FOOT + 0.5}H${WIDTH}`} stroke={RULE} />
      <path d={`M${mark.x.toFixed(1)} ${mark.y.toFixed(1)}V${FOOT + 5}`} stroke={CORAL} strokeDasharray="1 3" strokeLinecap="round" />
      <g fill="none" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
        {lines.map((line, i) => i !== about && <path key={i} d={path(line)} stroke={RULE} strokeWidth={1.25} />)}
        <path d={path(lines[about])} stroke={INK} strokeWidth={1.75} />
      </g>
      <circle cx={mark.x} cy={mark.y} r={4.5} fill={CORAL} stroke="rgb(var(--bg))" strokeWidth={2} />
      <text x={tag.x} y={tag.y} textAnchor="middle" dominantBaseline="central" fontSize={VALUE_TYPE} fontWeight={600} className="fill-accent-text" stroke="rgb(var(--bg))" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke">{value}</text>
      <text x={within(mark.x, textWidth(where, TYPE) / 2)} y={FOOT + 19} textAnchor="middle" className="fill-fg-muted">{where}</text>
    </svg>
  );
}

/** The middle of a text that is `half` as wide on each side, as near to `x` as the drawing has room for it. */
const within = (x: number, half: number): number => Math.min(Math.max(x, half), WIDTH - half);

/** The middle of the number beside its mark: over it, or on the first other side where fewer lines run through. Under it, it keeps clear of the dotted line. */
function freeSpot(mark: Pick<Point, "x" | "y">, half: number, lines: readonly (readonly Pick<Point, "x" | "y">[])[]): { x: number; y: number } {
  const spots = [{ x: within(mark.x, half), y: mark.y - 16 }, { x: mark.x - half - 5, y: mark.y + 17 }, { x: mark.x + half + 5, y: mark.y + 17 }, { x: mark.x + half + 8, y: mark.y }, { x: mark.x - half - 8, y: mark.y }];
  const crossed = (spot: { x: number; y: number }): number => {
    if (spot.y < 6 || spot.y > FOOT - 8 || spot.x < half || spot.x + half > WIDTH) return Infinity;
    return lines.filter((line) => [-1, -0.5, 0, 0.5, 1].some((side) => Math.abs(heightAt(line, spot.x + side * half) - spot.y) < 9)).length;
  };
  return spots.reduce((a, b) => (crossed(b) < crossed(a) ? b : a));
}

/** Where a line is at `x`: nowhere before its first point and after its last. */
function heightAt(line: readonly Pick<Point, "x" | "y">[], x: number): number {
  const i = line.findIndex((point, i) => i > 0 && point.x >= x && line[i - 1].x <= x);
  if (i < 0) return Infinity;
  const [from, to] = [line[i - 1], line[i]];
  return from.y + ((x - from.x) / (to.x - from.x || 1)) * (to.y - from.y);
}

/** Bars from zero in ink, with the one the chart is about in coral. */
function SmallBars({ bars: { title, y, bars }, about }: { bars: Bars; about: number }) {
  const values = bars.map(({ value }) => value);
  const show = printerFor(y.unit, values);
  const most = y.unit === "share" ? 1 : Math.max(...values.map(Math.abs)) || 1;
  const words = `${title}: ${bars.map(({ name, value }) => `${name} ${print(value, y.unit)}`).join(", ")}.`;
  return (
    <div role="img" aria-label={words} className="w-[16.5rem] max-w-full space-y-2 text-[0.8125rem] leading-tight">
      {bars.map(({ name, value }, i) => (
        <div key={name} className={i === about ? "font-semibold text-accent-text" : undefined}>
          <div className="flex justify-between gap-3"><span className="min-w-0 truncate">{name}</span><span className="tabular-nums">{show(value)}</span></div>
          <div className="mt-1 h-1.5 border-s border-border-strong"><div className={i === about ? "h-full bg-accent" : "h-full bg-ink"} style={{ width: `${(Math.abs(value) / most) * 100}%` }} /></div>
        </div>
      ))}
    </div>
  );
}
