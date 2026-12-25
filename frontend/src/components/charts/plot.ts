/** Where everything goes on the plot of recall against time, in pixels. */

import { formatShare } from "@/lib/utils/format";
import { indexName } from "./indexKinds";
import { APART, crosses, distance, meet, placeNames, shared, textWidth, type Box, type Named, type Placed, type Spot } from "./labels";
import { along, linearAxis, logAxis, type Axis } from "./scales";
import { aboutTheSame, BEST, bestTrade, byTime, clearlyFaster, ENOUGH, exactOf, SAME_MS, timesAsFast, type Measured } from "./trade";

/** Room for the numbers along the axes, and over the top line for the name of the best trade, clear of the words over the plot: a small library puts every mark on that line, and a mark right under it pushes the name up. */
export const EDGE = { top: 76, right: 30, bottom: 28, left: 54 };
/** No name goes higher than this, so that none comes near the words over the plot. */
const AIR = 12;
/** The plot sets its type in pixels, so that a name fits the room that was reckoned for it. */
export const TYPE = 13;
export const LINE = 17;
/** The one number that stands large, over the name of the best trade: how many times as fast it is. */
export const LEAD = { size: 28, line: 31, words: "as fast" };
/** A wider name takes two lines. What does not fit on those is cut short here, and whole in the sentence under the plot and in the list. */
const WIDEST = 190;
/** How far a mark reaches from its middle, and how far the best one does, which is drawn larger. */
const REACH = 10;
const RING = 14;
/** Marks nearer to each other than this lie on one another, and beside one alone there is no place for a name that is plainly its own. */
const TOGETHER = 16;
/** One that finds no place for a name of its own shares the stack of its neighbour, if that is no further than this. */
const BESIDE = 48;
/** In a stack of names each stands after its mark, drawn small: this is how much room that takes. */
export const KEY = 20;

type Tick = { value: number; at: number };

export type Plot = {
  /** Every step along the axis of time multiplies. */
  log: boolean;
  /** Along the bottom, and up the side. */
  times: Tick[];
  recalls: Tick[];
  /**
   * Where the best trade is looked for: an index in it finds enough and is clearly faster than the exact scan, and the words
   * say so. `at` is null where the plot has no free place for them. There is no corner where nothing can be that much faster.
   */
  corner: { area: Box; words: string[]; at: Box | null } | null;
  /** From its left edge to its right one: where an index is about as fast as the exact scan, right beside the corner. Null where none is. */
  same: { x: number; width: number } | null;
  /** How many times as fast as the exact scan the best trade is, to stand large over its name: "4.4×". Null where it is not, or where there is no room. */
  lead: string | null;
  /**
   * From the fastest to the slowest. The best trade and the exact scan always have a name beside them (`name`; `lines`: how
   * many it takes). Any other has a short one (`note`) where that fits right beside its mark, clear of everything else.
   * Marks that lie on one another have one place for all their names: it is the `name` of one of them, with the others
   * under it (`stack`).
   */
  points: Array<Spot & { index: Measured; name: (Placed & { text: string; lines: 1 | 2; stack: Stacked[] }) | null; note: Note | null }>;
  /** Those with no name in the plot, from left to right: a list under it has them. */
  rest: Stacked[];
};

/** A short name away from its mark: in a stack, after the first, or in the list under the plot. */
export type Stacked = { index: Measured; text: string };

/** A mark with the room its own name takes. */
type Mark = Named & { index: Measured; text: string; lines: 1 | 2 };
/** What gets one place for its name: a mark, or several that lie on one another. The name of `first` stands on top, and under it are the `rest`. */
type Group = Named & { marks: readonly Mark[]; first: Mark; rest: Stacked[] };

/** A short name, and which side of its mark it stands on. */
export type Note = Box & { text: string; side: "right" | "left" | "under" | "over" };

export function plotOf(indexes: readonly Measured[], width: number, height: number): Plot {
  const sorted = byTime(indexes);
  const [fastest, slowest] = [sorted[0].ms, sorted[sorted.length - 1].ms];
  // With one time far longer than the rest, an even scale would press the others together. A time of nothing has no place on one that multiplies.
  const log = fastest > 0 && slowest / fastest > 10;
  const times = log ? logAxis(fastest, slowest) : linearAxis(0, slowest);
  const recalls = linearAxis(Math.min(0.9, ...indexes.map((index) => index.recall)), 1);
  const [across, down] = [width - EDGE.left - EDGE.right, height - EDGE.top - EDGE.bottom];
  const atTime = (ms: number) => EDGE.left + along(times, ms) * across;
  const atRecall = (recall: number) => EDGE.top + (1 - along(recalls, recall)) * down;
  const ticks = (axis: Axis, at: (value: number) => number): Tick[] => axis.ticks.map((value) => ({ value, at: at(value) }));

  const best = bestTrade(indexes);
  const spots = partHidden(sorted.map((index) => ({ x: atTime(index.ms), y: atRecall(index.recall) })), EDGE.left + across / 2);
  const exact = exactOf(indexes);
  const isNamed = ({ index }: { index: Measured }) => index === best || index === exact;
  const short = shortNames(sorted);
  const marksWith = (lead: string | null): Mark[] => sorted.map((index, i) => {
    const { width, lines } = setName(index.name);
    if (index !== best) return { index, text: index.name, lines, ...spots[i], reach: REACH, width: width + 2, height: lines * LINE };
    const across = lead ? textWidth(lead, LEAD.size) + textWidth(` ${LEAD.words}`, TYPE) : 0;
    return { index, text: index.name, lines, ...spots[i], reach: RING, width: Math.max(width, across, textWidth(BEST, TYPE)) + 2, height: (lines + 1) * LINE + (lead ? LEAD.line : 0) };
  });
  /** One stack for marks that lie on one another: the one that has a name anyway comes first, and then they stand from left to right. */
  const stackOf = (heap: readonly Mark[]): Group => {
    const own = heap.find(({ index }) => index === best) ?? heap.find(isNamed);
    const first = own ?? { ...heap[0], text: short[sorted.indexOf(heap[0].index)], lines: 1, width: textWidth(short[sorted.indexOf(heap[0].index)], TYPE) + 2, height: LINE };
    const rest = heap.filter(({ index }) => index !== first.index).map(({ index }) => ({ index, text: index === exact ? index.name : short[sorted.indexOf(index)] }));
    const [xs, ys] = [heap.map(({ x }) => x), heap.map(({ y }) => y)];
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return {
      marks: heap, first, rest,
      x: (left + right) / 2, y: (top + bottom) / 2, wide: (right - left) / 2, tall: (bottom - top) / 2, reach: Math.max(...heap.map(({ reach }) => reach)),
      width: KEY + Math.max(first.width, ...rest.map(({ text }) => textWidth(text, TYPE) + 2)), height: first.height + rest.length * LINE,
    };
  };
  const edge = exact ? edgeOf(sorted, spots, exact, atTime) : EDGE.left;
  const area = edge > EDGE.left ? { x: EDGE.left, y: EDGE.top, width: edge - EDGE.left, height: atRecall(ENOUGH) - EDGE.top } : null;
  const room = { x: EDGE.left, y: AIR, width: width - EDGE.left, height: height - EDGE.bottom - AIR };
  const place = (lead: string | null, heaps: ReadonlyArray<readonly number[]>) => {
    const marks = marksWith(lead);
    const stacks = heaps.map((heap) => stackOf(heap.map((i) => marks[i])));
    const alone = marks.filter((mark) => !stacks.some((stack) => stack.marks.includes(mark)));
    const named: Group[] = [...alone.filter(isNamed).map((mark) => ({ ...mark, marks: [mark], first: mark, rest: [] })), ...stacks];
    const names = placeNames(named, room, area ? edges(area) : [], alone.filter((mark) => !isNamed(mark)));
    return { lead, marks, named, names };
  };
  // Among many marks on a phone a name can be pushed over the edge, or so far away that the line to it runs through others or that it seems to be another's.
  const isClear = ({ marks, named, names }: ReturnType<typeof place>): boolean => names.every((name, i) => {
    const own = named[i].marks;
    const away = Math.min(...own.map((mark) => distance(mark, name)));
    return shared(name, room) >= name.width * name.height - 0.5 && names.every((other) => other === name || !(shared(name, other) || (name.tie && (crosses(name.tie, other) || (other.tie && meet(name.tie, other.tie)))))) && marks.every((mark) => own.includes(mark) || (
      name.tie ? !crosses(name.tie, { x: mark.x - 8, y: mark.y - 8, width: 16, height: 16 }) : distance(mark, name) > away
    ));
  });
  const fast = best && timesAsFast(best, exact);
  /** All names, with a stack for each of the `heaps`. The large number is there if it leaves them clear. */
  const nameAll = (heaps: ReadonlyArray<readonly number[]>) => {
    const large = fast ? place(fast, heaps) : null;
    const placed = large && isClear(large) ? large : place(null, heaps);
    const { marks, named, names } = placed;
    const corner = area && cornerFor(area, marks, names);
    const taken = [...names, ...(corner?.at ? [corner.at] : []), ...(area ? edges(area) : [])];
    const hasName = (mark: Mark) => named.some((group) => group.marks.includes(mark));
    const notes = notesFor(marks, short, hasName, taken, names, { x: EDGE.left + 4, y: 0, width: width - EDGE.left - 4, height: height - EDGE.bottom - 4 });
    return { ...placed, corner, notes, nameless: marks.flatMap((mark, i) => (hasName(mark) || notes[i] ? [] : [i])), clear: isClear(placed) };
  };
  let all = nameAll(heapsOf(spots));
  if (!all.clear) all = nameAll([]);
  // Whoever is left without a name joins a neighbour. That can take the place of another name, and then that one joins too.
  const joining = new Set(all.nameless);
  for (let round = 0, now = all; now.nameless.length && round < 3; round++) {
    now = nameAll(heapsOf(spots, [...joining]));
    if (now.clear && now.nameless.length < all.nameless.length) all = now;
    now.nameless.forEach((i) => joining.add(i));
  }
  const { lead, marks, named, names, corner, notes } = all;
  const same = exact ? besideScan(sorted, spots, exact, edge, width - EDGE.right, atTime) : null;
  const points = marks.map((mark, i) => {
    const { index, x, y } = mark;
    const at = named.findIndex(({ first }) => first.index === index);
    return { index, x, y, name: at < 0 ? null : { ...names[at], text: named[at].first.text, lines: named[at].first.lines, stack: named[at].rest }, note: notes[i] };
  });
  const rest = all.nameless.map((i) => ({ index: sorted[i], text: short[i] }));
  return { log, corner, same, lead, times: ticks(times, atTime), recalls: ticks(recalls, atRecall), points, rest };
}

/** "Graph" for "Graph, 16 links", unless another of them would be called that too. */
function shortNames(indexes: readonly Measured[]): string[] {
  const short = indexes.map(({ name, kind }) => (name.startsWith(indexName(kind)) ? indexName(kind) : name));
  return short.map((name, i) => (short.indexOf(name) === short.lastIndexOf(name) ? name : indexes[i].name));
}

/** A short name right beside every mark that has none yet, or null where each side of it is taken. Those with the most room around them come first. */
function notesFor(
  marks: readonly Mark[], texts: readonly string[], hasName: (mark: Mark) => boolean, taken: readonly Box[], names: readonly Placed[], within: Box,
): Array<Note | null> {
  const notes: Array<Note | null> = marks.map(() => null);
  const crowd = marks.map((mark) => marks.filter((other) => Math.hypot(other.x - mark.x, other.y - mark.y) < 60).length);
  const order = marks.map((_, i) => i).filter((i) => !hasName(marks[i])).sort((a, b) => crowd[a] - crowd[b] || a - b);
  for (const i of order) {
    const { x, y, reach } = marks[i];
    const size = { text: texts[i], width: textWidth(texts[i], TYPE) + 2, height: LINE };
    // Over the mark or under it: in the middle, or from either side of the mark on, and near the edge as far in as it must.
    const inLine = [x - size.width / 2, x - reach, x + reach - size.width].map((left) => Math.min(Math.max(left, within.x), within.x + within.width - size.width));
    const places: Note[] = [
      { ...size, side: "right", x: x + reach + 7, y: y - LINE / 2 }, { ...size, side: "left", x: x - reach - 7 - size.width, y: y - LINE / 2 },
      ...inLine.flatMap((left): Note[] => [{ ...size, side: "under", x: left, y: y + reach + 4 }, { ...size, side: "over", x: left, y: y - reach - 4 - LINE }]),
    ];
    const others = [...taken, ...notes.filter((note) => note !== null)].map((box) => ({ x: box.x - 6, y: box.y - 1, width: box.width + 12, height: box.height + 2 }));
    notes[i] = places.find((place) => (
      shared(place, within) > size.width * LINE - 0.5
      && others.every((box) => !shared(place, box))
      && names.every(({ tie }) => !tie || !crosses(tie, place))
      && marks.every((other, j) => j === i || distance(other, place) > Math.max(other.reach + 3, distance(marks[i], place) + 1))
    )) ?? null;
  }
  return notes;
}

/** How wide a name is, and on how many lines. Two break where the longer of them is shortest. */
function setName(name: string): { width: number; lines: 1 | 2 } {
  const whole = textWidth(name, TYPE);
  if (whole <= WIDEST) return { width: whole, lines: 1 };
  const words = name.split(" ");
  const longer = words.slice(1).map((_, i) => Math.max(...[words.slice(0, i + 1), words.slice(i + 1)].map((line) => textWidth(line.join(" "), TYPE))));
  return { width: Math.min(...longer, WIDEST), lines: 2 };
}

/**
 * Which marks lie on one another, as places in `spots`, from the left: one lies on the next, and that on another. One on its
 * own is not among them. One of the `nameless` goes with the mark nearest to it, also where the two stand side by side.
 */
function heapsOf(spots: readonly Spot[], nameless: readonly number[] = []): number[][] {
  const between = (i: number, j: number) => Math.hypot(spots[i].x - spots[j].x, spots[i].y - spots[j].y);
  const neighbour = new Map(nameless.map((i) => [i, [...spots.keys()].filter((j) => j !== i && between(i, j) < BESIDE).sort((a, b) => between(i, a) - between(i, b))[0]]));
  const together = (i: number, j: number) => between(i, j) < TOGETHER || neighbour.get(i) === j || neighbour.get(j) === i;
  const left = new Set(spots.keys());
  return [...spots.keys()].flatMap((start) => {
    if (!left.delete(start)) return [];
    const heap = [start];
    // It grows while it is gone through.
    for (const i of heap) for (const j of left) if (together(i, j)) { left.delete(j); heap.push(j); }
    return heap.length > 1 ? [heap.sort((a, b) => a - b)] : [];
  });
}

/**
 * Of two marks in one place only the upper could be seen or pressed, so one steps aside, toward the middle and as little
 * as it must: the slower one in the left half, the faster one in the right half. So further left is still faster.
 * `spots` run from the fastest to the slowest.
 */
function partHidden(spots: readonly Spot[], middle: number): Spot[] {
  const half = spots.filter(({ x }) => x <= middle).length;
  return inTurn([...spots.slice(0, half), ...inTurn(spots.slice(half).reverse(), -1).reverse()], 1);
}

/** Each on its place, or further on (`way`) where one before it would hide it. None goes past one before it. */
function inTurn(spots: readonly Spot[], way: 1 | -1): Spot[] {
  const free: Spot[] = [];
  for (const { x, y } of spots) {
    const before = free.at(-1)?.x ?? x;
    let at = way > 0 ? Math.max(x, before) : Math.min(x, before);
    while (free.some((other) => Math.hypot(other.x - at, other.y - y) < APART)) at += way;
    free.push({ x: at, y });
  }
  return free;
}

/**
 * How far to the right an index is still clearly faster than the exact scan. Every mark as it is drawn, also one that stepped
 * aside, is on the side of this edge where it belongs, so the corner and `bestTrade` say the same of each.
 */
function edgeOf(sorted: readonly Measured[], spots: readonly Spot[], exact: Measured, atTime: (ms: number) => number): number {
  const inside = sorted.filter((index) => clearlyFaster(index, exact)).length;
  if (!inside && exact.ms <= SAME_MS) return EDGE.left;
  return Math.min(Math.max(atTime(exact.ms - SAME_MS), inside ? spots[inside - 1].x : EDGE.left), spots[inside].x);
}

/** From that edge on, as far as an index is about as fast as the exact scan. Null where only the scan itself is there. */
function besideScan(sorted: readonly Measured[], spots: readonly Spot[], exact: Measured, edge: number, end: number, atTime: (ms: number) => number): Plot["same"] {
  const isBeside = ({ ms }: Measured) => aboutTheSame(ms, exact.ms);
  if (sorted.filter(isBeside).length < 2) return null;
  const last = sorted.findLastIndex(isBeside);
  const to = Math.min(Math.max(atTime(exact.ms + SAME_MS), spots[last].x), spots[last + 1]?.x ?? end, end);
  return { x: edge, width: to - edge };
}

/** The two dashed edges of the corner, as boxes that a name should not lie on. */
const edges = ({ x, y, width, height }: Box): Box[] => [{ x, y: y + height - 2, width, height: 4 }, { x: x + width - 2, y, width: 4, height }];

/** The words take what the marks and their names leave free: in the area on two lines or on one, or else right over it or under it. */
function cornerFor(area: Box, marks: readonly Named[], names: readonly Placed[]): Plot["corner"] {
  // Right beside a name they would read as a part of it.
  const apart = (at: Box): Box => ({ x: at.x - 14, y: at.y - 3, width: at.width + 28, height: at.height + 6 });
  const free = (at: Box) => marks.every((mark) => distance(mark, at) >= mark.reach) && names.every((name) => !shared(name, apart(at)) && !(name.tie && crosses(name.tie, at)));
  const two = ["Clearly faster than the exact scan", `and finds at least ${formatShare(ENOUGH)}`];
  const one = [two.join(" ")];
  const floor = area.y + area.height;
  const inside = (words: string[]) => (area.height >= words.length * LINE + 8 ? [{ words, y: floor - words.length * LINE - 5 }, { words, y: area.y + 3 }] : []);
  for (const { words, y } of [...inside(two), ...inside(one), { words: one, y: area.y - LINE - 4 }, { words: two, y: floor + 3 }, { words: one, y: floor + 3 }]) {
    const size = { width: Math.max(...words.map((line) => textWidth(line, TYPE))), height: words.length * LINE };
    for (let x = area.x + area.width - size.width - 8; x >= area.x + 8; x -= 8) {
      const at = { x, y, ...size };
      if (free(at)) return { area, words, at };
    }
  }
  return { area, words: one, at: null };
}
