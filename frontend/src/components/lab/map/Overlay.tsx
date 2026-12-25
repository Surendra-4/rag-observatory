import * as React from "react";
import type { Box } from "@/components/charts/labels";
import { cn } from "@/lib/utils/cn";
import styles from "./map.module.css";
import type { Mark } from "./marks";
import { MarkNumber, RINGS } from "./MarkChip";
import type { DotStyle } from "./paint";
import { placeTags, WIDEST, type Tag } from "./tags";
import { BESIDE, NUMBER, RING, type Frame, type Point } from "./view";

/** The question, placed by the same projection as the passages. */
export type MapQuestion = { x: number; y: number; text?: string };

/** The way a search took through the graph, layer by layer, where part of it is not known (`gaps`), and the node it is looking at while it is being played. */
export type Way = { paths: number[][]; gaps: Array<[from: number, to: number]>; start: number; at: number | null };

/** The dot of a passage that was marked, on the screen. */
export type MarkedDot = {
  mark: Mark;
  /** Where the passage is. */
  spot: Point;
  /** Where its dot is drawn: there, or beside it if something else is in the way. */
  at: Point;
  /** The middle of its number. */
  number: Point;
  radius: number;
  /** Null until the colours of the page are known. */
  look: DotStyle | null;
};

const INDEX = { stroke: "rgb(var(--ink))" };

/**
 * What lies over the dots: the question, the dots of what was found with their rings and numbers, the way through a graph, and
 * the rings around the dots someone looks at. No line runs from the question to what it found: how far it is says that. All of
 * it is also said in words beside the map, so it is hidden from screen readers.
 */
export function Overlay({ frame, place, dotsIn, question, asked, marked, way, ties, waits, rings }: {
  frame: Frame;
  /** Where a dot is on the screen. */
  place: (id: number) => Point;
  /** How many dots lie in a box on the screen, for the words to keep off them. */
  dotsIn?: (box: Box) => number;
  question: MapQuestion | null;
  /** Where the question is on the screen. */
  asked: Point | null;
  marked: readonly MarkedDot[];
  way: Way | null;
  /** Links to show from the dot being looked at. */
  ties: { from: number; to: number[] } | null;
  /** Hold the question back until the map is seen. */
  waits: boolean;
  rings: Array<{ id: number; at: Point; chosen: boolean }>;
}) {
  const landing = question ? `${question.x},${question.y}` : ""; // a new question lands again
  const tags = placeTags(frame, marked.flatMap(({ at, number }) => [at, number]), question && asked && { at: asked, words: question.text ? [question.text, "Question"] : ["Question"] }, way && place(way.start), dotsIn);
  return (
    <div aria-hidden="true" className={cn("pointer-events-none absolute inset-0", waits && styles.waits)}>
      <svg width={frame.width} height={frame.height} className="absolute inset-0">
        {ties && ties.to.map((id) => <Line key={id} from={place(ties.from)} to={place(id)} strokeWidth={1.5} style={INDEX} />)}
        {way && <WayLines way={way} place={place} />}
        {marked.map((one, i) => <Found key={`${landing},${one.mark.id}`} {...one} delay={260 + i * 60} />)}
      </svg>
      {tags.start && <Words {...tags.start} />}
      {marked.map(({ mark, number }, i) => (
        <At key={`${landing},${mark.id}`} point={number}>
          <MarkNumber mark={mark} className={cn("-ml-2 -mt-2", styles.arrive)} style={{ animationDelay: `${420 + i * 60}ms` }} />
        </At>
      ))}
      {question && asked && (
        <React.Fragment key={landing}>
          <At point={asked}>
            <span className={cn("absolute -left-9 -top-9 h-[4.5rem] w-[4.5rem] rounded-full border border-accent", styles.ring)} />
            <span data-question className={cn("absolute -left-3 -top-3 grid h-6 w-6 place-items-center rounded-full bg-accent font-display text-base leading-none text-accent-fg before:content-['?'] shadow-[0_0_0_2px_rgb(var(--bg))]", styles.land)} />
          </At>
          {tags.question && <Words {...tags.question} />}
        </React.Fragment>
      )}
      {rings.map(({ id, at, chosen }) => (
        <At key={id} point={at}><span data-ring={id} className={cn("absolute -left-4 -top-4 h-8 w-8 rounded-full border-fg", chosen ? "border-2" : "border")} /></At>
      ))}
    </div>
  );
}

function At({ point, children }: { point: Point; children: React.ReactNode }) {
  return <div className="absolute left-0 top-0" style={{ transform: `translate(${point.x}px, ${point.y}px)` }}>{children}</div>;
}

function Line({ from, to, ...rest }: Omit<React.SVGProps<SVGLineElement>, "from" | "to"> & { from: Point; to: Point }) {
  return <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} {...rest} />;
}

/** The point `far` pixels before the end of a line, or its start where it is shorter than that. */
function before({ x, y }: Point, from: Point, far: number): Point {
  const length = Math.max(Math.hypot(x - from.x, y - from.y), 1);
  const share = Math.min(far / length, 1);
  return { x: x + (from.x - x) * share, y: y + (from.y - y) * share };
}

/** The dot of one passage in its ring. Where it had to step aside, a short line leads to where the passage is. */
function Found({ mark, spot, at, number, radius, look, delay }: MarkedDot & { delay: number }) {
  const ring = radius + RING;
  const away = (point: Point) => Math.hypot(point.x - at.x, point.y - at.y);
  return (
    <g data-dot={mark.id}>
      <g className={cn("fill-none stroke-ink", styles.fade)} strokeLinecap="round" style={{ animationDelay: `${delay}ms` }}>
        {away(spot) > ring && <Line data-leader from={spot} to={before(at, spot, ring)} opacity={0.65} />}
        {away(spot) > ring && <circle cx={spot.x} cy={spot.y} r={1.5} className="fill-ink" stroke="none" />}
        {away(number) > radius + BESIDE + NUMBER / 2 && <Line from={before(at, number, ring)} to={number} opacity={0.65} />}
        <circle data-ringed cx={at.x} cy={at.y} r={ring} {...RINGS[mark.kind]} />
      </g>
      {look && <Dot at={at} radius={radius} look={look} />}
    </g>
  );
}

/** A dot as `paint.ts` draws it. */
function Dot({ at: { x, y }, radius, look: { fill, line, alpha, hollow, shape } }: { at: Point; radius: number; look: DotStyle }) {
  if (shape && radius >= 3) {
    return (
      <g opacity={alpha} transform={`translate(${x} ${y}) scale(${radius / 7})`} strokeLinejoin="round">
        <path d={shape} fill={line} stroke={line} strokeWidth={hollow ? 3.4 : 1.5} />
        {hollow && <path d={shape} fill={fill} />}
      </g>
    );
  }
  return (
    <g opacity={alpha}>
      <circle cx={x} cy={y} r={radius} fill={line} />
      <circle cx={x} cy={y} r={radius - Math.min(1.25, radius / 2)} fill={fill} opacity={hollow ? 1 : Math.min(Math.max((radius - 3.4) / 1.2, 0), 1)} />
    </g>
  );
}

function WayLines({ way, place }: { way: Way; place: (id: number) => Point }) {
  const through = (nodes: number[]) => nodes.map((id) => { const { x, y } = place(id); return `${x.toFixed(1)},${y.toFixed(1)}`; }).join(" ");
  const start = place(way.start);
  const at = way.at === null ? null : place(way.at);
  return (
    <g fill="none" style={INDEX} strokeLinecap="round" strokeLinejoin="round">
      {way.paths.map((path, i) => <polyline key={i} data-way={path.join(" ")} points={through(path)} strokeWidth={2.5} />)}
      {way.gaps.map(([from, to]) => <Line key={`${from} ${to}`} data-gap={`${from} ${to}`} from={place(from)} to={place(to)} strokeWidth={2} strokeDasharray="1 7" />)}
      <circle cx={start.x} cy={start.y} r={11} strokeWidth={2} />
      {at && <circle cx={at.x} cy={at.y} r={9} strokeWidth={2} />}
    </g>
  );
}

/** On the page itself, with a little of it behind them. How wide words are is only estimated to find them a place, so what is cut short is what is wider than any may be. */
function Words({ text, left, top }: Tag) {
  return (
    <span dir="auto" className="absolute left-0 top-0 truncate bg-bg/85 px-1.5 font-display text-[0.9375rem] italic leading-6" style={{ maxWidth: WIDEST, transform: `translate(${left}px, ${top}px)` }}>
      {text}
    </span>
  );
}
