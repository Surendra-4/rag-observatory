/**
 * What the chart of a sweep draws, and what it says in words. A place across is a share of the plot's width; a place up
 * or down, and the size of a name, is in pixels. So the drawing that is made on the server is right at any width.
 */

import { textWidth } from "@/components/charts/labels";
import { along, linearAxis, logAxis, type Axis as Scale } from "@/components/charts/scales";
import type { Axis, Series, Sweep, Unit } from "@/lib/findings/types";
import { labelled, print, printerFor } from "@/lib/findings/units";

/** Of the plot itself, without the numbers around it. */
export const HEIGHT = 300;
/** The type in the drawing, in pixels, so that a name fits the room that was reckoned for it. */
export const TYPE = 13;
export const ROW = 17;
/** A longer name takes a second row. */
const LONGEST = 196;
/** How far a mark reaches from its middle, and where the names beside the plot begin. */
const REACH = 8;
export const COLUMN = 18;
/** What the mark of a line takes in front of its name, with the space after it. */
const OWN_MARK = 16;
/** The middles of two marks that stand side by side lie this far apart, in pixels, where the marks have their full size. */
const BESIDE = 10;
/** Marks of one line hide nothing where they overlap by half: they have one shape and one colour. */
const TOUCHING = 0.5;
/** Farther than this from its point a mark would seem to belong to another place. */
const FARTHEST = 2 * BESIDE;
/** The sizes that the marks of a chart can have, as shares of the full one. */
const MARK_SIZES = [1, 0.85, 0.7, 0.6, 0.5, 0.4, 0.35];

type Tick = { value: number; at: number; text: string };
export type Point = {
  id: string;
  x: number;
  y: number;
  /** Its value, as it is printed: "86%". */
  value: string;
  /** All of it: "Passage size: 500 characters. Word search (BM25): 86%". */
  words: string;
};
type Line = {
  name: string;
  term?: string;
  /** From left to right. */
  points: Point[];
  /** The last of them, beside which the name can stand. */
  end: Point;
};
export type Drawing = {
  across: Tick[];
  up: Tick[];
  lines: Line[];
  /** The value the site starts with. */
  usual: Tick | null;
  /** What the chart says before anyone has pointed at it. */
  first: Point;
};

/**
 * Whether the values along the bottom were chosen, like those of a setting, and not measured, like a time: then every one
 * of them is a step of the scale. Lines that were measured at the same few values share most of them.
 */
export function wereTried({ x, series }: Sweep): boolean {
  if (x.unit === "ms" || x.unit === "s") return false;
  const all = series.flatMap(({ points }, line) => points.map((point) => ({ line, x: point.x })));
  const shared = all.filter((one) => all.some((other) => other.line !== one.line && other.x === one.x));
  return series.length === 1 || shared.length >= all.length / 2;
}

/** The values that were tried, from the lowest, and the one the site starts with among them. */
export const triedIn = ({ series, usual }: Sweep): number[] =>
  [...new Set([...series.flatMap(({ points }) => points.map(({ x }) => x)), ...(usual === undefined ? [] : [usual])])].sort((a, b) => a - b);

const alike = (a: Axis, b: Axis): boolean => a.label === b.label && a.unit === b.unit && !a.log === !b.log;

/**
 * `among` are the charts around it. Those that measure the same along the same setting have one scale, so that they can be
 * compared by eye. `about` is the line that the chart is about, and starts on.
 */
export function drawingOf(sweep: Sweep, among: readonly Sweep[] = [], about = Math.max(sweep.series.findIndex(({ usual }) => usual), 0)): Drawing {
  const { x, y, series, usual } = sweep;
  const tried = triedIn(sweep);
  const [lowest, highest] = [tried[0], tried[tried.length - 1]];
  const bottom: Scale = lowest === highest
    ? { from: lowest - 1, to: lowest + 1, ticks: tried, log: false }
    : wereTried(sweep) ? { from: lowest, to: highest, ticks: tried, log: !!x.log } : roundScale(lowest, highest, x);
  const compared = [sweep, ...among.filter((other) => alike(other.x, x) && alike(other.y, y))];
  const side = sideScale(compared.flatMap(({ series }) => series.flatMap(({ points }) => points.map((point) => point.y))), y);
  const placed = (value: number) => HEIGHT * (1 - along(side, value));

  const written = printerFor(x.unit, bottom.ticks);
  const lines = series.map((line, l): Line => {
    const points = inOrder(line).map((point, p): Point => ({
      id: `${l}-${p}`, x: along(bottom, point.x), y: placed(point.y), value: print(point.y, y.unit),
      words: `${labelled(x.label, point.x, x.unit)}${point.x === usual ? " (by default)" : ""}. ${titleOf(line)}: ${print(point.y, y.unit)}`,
    }));
    return { name: line.name, term: line.term, points, end: points[points.length - 1] };
  });
  const start = usual === undefined ? null : { value: usual, at: along(bottom, usual), text: written(usual) };
  const own = lines[about];
  return {
    across: bottom.ticks.map((value) => ({ value, at: along(bottom, value), text: written(value) })),
    up: side.ticks.map((value) => ({ value, at: placed(value), text: printerFor(y.unit, side.ticks)(value) })),
    lines,
    usual: start,
    first: [own, ...lines].flatMap(({ points }) => points).find((point) => start && point.x === start.at) ?? own.end,
  };
}

const inOrder = ({ points }: Series) => [...points].sort((a, b) => a.x - b.x);

/** Round numbers, as the unit counts them: a kilobyte has 1,024 bytes, and a minute 60 seconds. */
function roundScale(min: number, max: number, { unit, log }: Pick<Axis, "unit" | "log">): Scale {
  const size = stepOf(unit, max);
  const { from, to, ticks } = (log ? logAxis : linearAxis)(min / size, max / size);
  return { from: from * size, to: to * size, ticks: ticks.map((tick) => tick * size), log: !!log };
}

function stepOf(unit: Unit, max: number): number {
  if (unit === "bytes") return 1024 ** Math.max(Math.floor(Math.log(max) / Math.log(1024)), 0);
  return unit === "s" && max >= 120 ? 60 : 1;
}

/**
 * An amount starts at nothing, so that twice as much is twice as high. A share or a score may lie far from nothing, and
 * then the scale starts at a round number under the lowest. It keeps enough in sight that a small difference looks small.
 */
function sideScale(values: readonly number[], axis: Axis): Scale {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  if (axis.log) return roundScale(low, high, axis);
  const top = low < 0 ? Math.max(high, 0) : high;
  if (axis.unit !== "share" && axis.unit !== "plain") return roundScale(Math.min(low, 0), top, axis);
  const room = Math.max((top - low) * 1.1, axis.unit === "share" ? 0.25 : Math.abs(top) * 0.3);
  return roundScale(low < 0 ? top - room : Math.max(top - room, 0), top, axis);
}

/** Which of the numbers along the bottom are written, in so many pixels, so that no two touch: the marked one, then the two ends, then the others from the left. */
export function fitting(ticks: readonly Tick[], width: number, marked: number | null): number[] {
  const taken: [from: number, to: number][] = [];
  const first = [ticks.find(({ value }) => value === marked), ticks[0], ticks[ticks.length - 1]].filter((tick) => tick !== undefined);
  const written = [...new Set([...first, ...ticks])].filter(({ at, text }) => {
    const [middle, half] = [at * width, textWidth(text, TYPE) / 2 + 5];
    if (taken.some(([from, to]) => middle + half > from && middle - half < to)) return false;
    taken.push([middle - half, middle + half]);
    return true;
  });
  return written.map(({ value }) => value).sort((a, b) => a - b);
}

// ---- The names at the ends of the lines ---- //

type Named = Pick<Line, "name" | "term">;

/** How large a name is, with its usual term after it. */
export function roomOf({ name, term = "" }: Named): { width: number; height: number } {
  const space = textWidth(" ", TYPE);
  let [rows, row, widest] = [1, 0, 0];
  for (const word of `${name} ${term}`.trim().split(" ")) {
    const wide = textWidth(word, TYPE);
    if (row && row + space + wide > LONGEST) [rows, row] = [rows + 1, 0];
    row += (row && space) + wide;
    widest = Math.max(widest, row);
  }
  return { width: Math.ceil(Math.min(widest, LONGEST)) + 2, height: rows * ROW };
}

/** The room beside the plot that the names need. */
export const besideThePlot = (lines: readonly Named[]): number => COLUMN + OWN_MARK + Math.max(...lines.map((line) => roomOf(line).width));

/** The tops of the names beside the plot, if each can stand level with the end of its own line. Otherwise null: then all of them stand over the chart. */
export function namesBeside(lines: readonly Line[]): number[] | null {
  if (lines.some(({ end }) => end.x !== 1)) return null;
  const heights = lines.map((line) => roomOf(line).height);
  const tops = spread(lines.map(({ end }, i) => ({ at: end.y, height: heights[i] })), -ROW / 2, HEIGHT + ROW / 2);
  return tops.every((top, i) => Math.abs(top + heights[i] / 2 - lines[i].end.y) < ROW / 3) ? tops : null;
}

/** The tops of names under each other: none on another, each as near to its end (`at`) as it can be, and all between `low` and `high`. */
export function spread(names: readonly { at: number; height: number }[], low: number, high: number): number[] {
  type Stack = { members: number[]; height: number; /** The sum of where each member would have the stack begin. */ wishes: number; top: number };
  const stack = (members: number[], height: number, wishes: number): Stack => ({ members, height, wishes, top: Math.max(low, Math.min(wishes / members.length, high - height)) });
  const stacks: Stack[] = [];
  for (const i of names.map((_, i) => i).sort((a, b) => names[a].at - names[b].at)) {
    let last = stack([i], names[i].height, names[i].at - names[i].height / 2);
    for (let above = stacks.at(-1); above && above.top + above.height > last.top; above = stacks.at(-1)) {
      stacks.pop();
      last = stack([...above.members, ...last.members], above.height + last.height, above.wishes + last.wishes - last.members.length * above.height);
    }
    stacks.push(last);
  }
  const tops: number[] = [];
  for (const { members, top } of stacks) members.reduce((y, i) => { tops[i] = y; return y + names[i].height; }, top);
  return tops;
}

// ---- The marks ---- //

type Spot = { id: string; line: number; x: number; y: number };
export type Marks = {
  /** Of every mark in the chart, as a share of the full size. */
  size: number;
  /** How far beside its point each mark stands, in pixels, by the point's id. */
  aside: ReadonlyMap<string, number>;
};

/**
 * Every point has the mark of its line, because each was measured. Marks that would lie on each other stand side by side
 * around the place where they meet. They are as large as they can be without one of them hiding that of another line.
 * Where even the smallest have no room they stay on their points.
 */
export function marksOn(lines: readonly Pick<Line, "points">[], width: number): Marks {
  const spots = lines.flatMap(({ points }, line) => points.map(({ id, x, y }): Spot => ({ id, line, x: x * width, y })));
  const at = new Map(spots.map(({ id, x }) => [id, x]));
  const marks = (size: number) => ({ size, placed: sideBySide(spots, BESIDE * size, width) });
  const clear = ({ size, placed }: ReturnType<typeof marks>) =>
    placed.every((one, i) => Math.abs(one.x - at.get(one.id)!) <= FARTHEST && !placed.slice(i + 1).some((other) => meet(one, other, BESIDE * size - 0.01)));
  const roomy = MARK_SIZES.map(marks).find(clear);
  const { size, placed } = roomy ?? { size: MARK_SIZES[MARK_SIZES.length - 1], placed: spots };
  return { size, aside: new Map(placed.map(({ id, x }) => [id, x - at.get(id)!])) };
}

const far = (one: Pick<Spot, "x" | "y">, other: Pick<Spot, "x" | "y">): number => Math.hypot(one.x - other.x, one.y - other.y);

const meet = (one: Spot, other: Spot, apart: number): boolean => far(one, other) < apart * (one.line === other.line ? TOUCHING : 1);

/** Those that meet are moved `apart` along the bottom, in the order they are in, and stay in the plot. */
function sideBySide(spots: readonly Spot[], apart: number, width: number): Spot[] {
  let groups: Spot[][] = [];
  for (const spot of spots) {
    const meets = (group: Spot[]) => group.some((other) => meet(spot, other, apart));
    groups = [...groups.filter((group) => !meets(group)), [...groups.filter(meets).flat(), spot]];
  }
  return groups.flatMap((group) => {
    if (group.length === 1) return group;
    const wide = (group.length - 1) * apart;
    const middle = group.reduce((sum, { x }) => sum + x, 0) / group.length;
    const from = Math.max(0, Math.min(middle - wide / 2, width - wide));
    return [...group].sort((a, b) => a.x - b.x || a.line - b.line).map((spot, i) => ({ ...spot, x: from + i * apart }));
  });
}

// ---- The value of a point ---- //

/** The tag that it is written on, in pixels: its type, the room on each side of the words, and half of its height. */
const TAG = { type: 14, side: 8, half: 12 };
/** What is around the plot on any screen: the numbers on its left, and the margin on its right. */
const AROUND = { left: 24, right: 16 };

/** The middle of the tag, in pixels: above the point, or on the first other side where it hides fewer points. */
export function tagAt(point: Point, points: readonly Point[], width: number): { x: number; y: number } {
  const [x, y, half] = [point.x * width, point.y, textWidth(point.value, TAG.type) / 2 + TAG.side];
  const [aside, away] = [half + 2 * REACH, TAG.half + 2 * REACH];
  const held = Math.min(Math.max(x, half - AROUND.left), width + AROUND.right - half);
  const sides = [{ x: held, y: y - away }, { x: held, y: y + away }, { x: x + aside, y }, { x: x - aside, y }];
  const hides = (tag: { x: number; y: number }): number => {
    // Half a pixel, for a tag that is held right at the edge.
    if (tag.y < 0 || tag.y > HEIGHT || tag.x < 0 || tag.x + half > width + AROUND.right + 0.5) return Infinity;
    return points.filter((other) => Math.abs(other.x * width - tag.x) < half + REACH / 2 && Math.abs(other.y - tag.y) < TAG.half + REACH / 2).length;
  };
  return sides.reduce((a, b) => (hides(b) < hides(a) ? b : a));
}

// ---- In words ---- //

const titleOf = ({ name, term }: Named): string => (term ? `${name} (${term})` : name);

/** Within a sentence. A name made of letters keeps its capitals. */
const inside = (label: string): string => label.replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase());

/** The course of a line, for whoever cannot see it: where it starts and ends, and its highest and lowest points where they lie between. */
export function lineInWords({ x, y }: Sweep, series: Series): string {
  const points = inOrder(series);
  const [first, last] = [points[0], points[points.length - 1]];
  const at = (point: typeof first) => `${print(point.y, y.unit)} at ${print(point.x, x.unit)}`;
  const line = `${titleOf(series)}, by ${inside(x.label)}`;
  if (points.length === 1) return `${line}: ${at(first)}.`;
  const turn = (word: string, point: typeof first) => (point.y === first.y || point.y === last.y ? "" : ` ${word} at ${print(point.x, x.unit)}: ${print(point.y, y.unit)}.`);
  const highest = points.reduce((a, b) => (b.y > a.y ? b : a));
  const lowest = points.reduce((a, b) => (b.y < a.y ? b : a));
  return `${line}: ${at(first)}, ${at(last)}.${turn("Highest", highest)}${turn("Lowest", lowest)}`;
}

/** The point nearest to a place on the plot, in pixels. */
export function nearest(points: readonly Point[], x: number, y: number, width: number): Point {
  const far = (point: Point) => Math.hypot(point.x * width - x, point.y - y);
  return points.reduce((a, b) => (far(b) < far(a) ? b : a));
}
