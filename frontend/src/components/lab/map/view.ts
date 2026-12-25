/**
 * The arithmetic of looking at the map. "Map" coordinates are the ones the points come in (about -1 to 1, y upwards);
 * "screen" coordinates are CSS pixels from the top left corner of the frame.
 */

import { rng } from "@/lib/lab/vectors";

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/** The map point in the middle of the frame, and how many times larger than "everything in view" it is drawn. */
export type View = Point & { zoom: number };

/**
 * The rectangle the map is drawn in, what has to fit into it, and the pixels per map unit when it just does. `margin`
 * is the room left beside (x) and above and below (y) the outermost dots, for their numbers and for the controls.
 */
export type Frame = Size & { bounds: Bounds; margin: Point; unit: number };

/** Map to screen in numbers: screen x = x * scale + left, screen y = top - y * scale. */
export type Transform = { scale: number; left: number; top: number };

export const MAX_ZOOM = 60;
/** The least width and height of the map in map units: a single dot has none of its own. */
const LEAST_EXTENT = 0.02;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/** The box around all points (x and y in turn), and around the question if it lies outside. */
export function boundsOf(points: Float32Array, question?: Point | null): Bounds {
  const box = question
    ? { minX: question.x, maxX: question.x, minY: question.y, maxY: question.y }
    : { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (let i = 0; i + 1 < points.length; i += 2) {
    if (points[i] < box.minX) box.minX = points[i];
    if (points[i] > box.maxX) box.maxX = points[i];
    if (points[i + 1] < box.minY) box.minY = points[i + 1];
    if (points[i + 1] > box.maxY) box.maxY = points[i + 1];
  }
  return box.minX <= box.maxX ? box : { minX: -1, maxX: 1, minY: -1, maxY: 1 };
}

export function frameFor({ width, height }: Size, bounds: Bounds, margin: Point): Frame {
  const across = Math.max(bounds.maxX - bounds.minX, LEAST_EXTENT);
  const down = Math.max(bounds.maxY - bounds.minY, LEAST_EXTENT);
  const unit = Math.min(Math.max(width - 2 * margin.x, 1) / across, Math.max(height - 2 * margin.y, 1) / down);
  return { width, height, bounds, margin, unit };
}

/** Everything in view, in the middle. */
export function home({ bounds }: Frame): View {
  return { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2, zoom: 1 };
}

export function transformOf(view: View, frame: Frame): Transform {
  const scale = frame.unit * view.zoom;
  return { scale, left: frame.width / 2 - view.x * scale, top: frame.height / 2 + view.y * scale };
}

export function toScreen({ scale, left, top }: Transform, { x, y }: Point): Point {
  return { x: x * scale + left, y: top - y * scale };
}

export function toMap({ scale, left, top }: Transform, { x, y }: Point): Point {
  return { x: (x - left) / scale, y: (top - y) / scale };
}

/** How a picture drawn for one view has to be scaled, and then moved, to fit another: x becomes x * times + right. */
export function refit(drawn: Transform, wanted: Transform): { times: number; right: number; down: number } {
  const times = wanted.scale / drawn.scale;
  return { times, right: wanted.left - drawn.left * times, down: wanted.top - drawn.top * times };
}

/** Move what is seen by so many pixels. The middle of the frame never leaves the box around the dots. */
export function panBy(view: View, frame: Frame, dx: number, dy: number): View {
  const { bounds } = frame;
  const { scale } = transformOf(view, frame);
  return {
    x: clamp(view.x - dx / scale, bounds.minX, bounds.maxX),
    y: clamp(view.y + dy / scale, bounds.minY, bounds.maxY),
    zoom: view.zoom,
  };
}

/**
 * Zoom by a factor while the map point under `at` stays under it. On the way out the view is drawn back to the
 * middle, so that zooming out all the way always ends with everything in view.
 */
export function zoomAt(view: View, frame: Frame, factor: number, at: Point): View {
  const zoom = clamp(view.zoom * factor, 1, MAX_ZOOM);
  const under = toMap(transformOf(view, frame), at);
  const scale = frame.unit * zoom;
  const x = under.x - (at.x - frame.width / 2) / scale;
  const y = under.y + (at.y - frame.height / 2) / scale;
  const middle = home(frame);
  const slack = factor < 1 ? 1 - 1 / zoom : 1;
  const across = ((frame.bounds.maxX - frame.bounds.minX) / 2) * slack;
  const down = ((frame.bounds.maxY - frame.bounds.minY) / 2) * slack;
  return { x: clamp(x, middle.x - across, middle.x + across), y: clamp(y, middle.y - down, middle.y + down), zoom };
}

/** As close as shows all of these map points with room around them, but not so close that nothing else is left to see. */
export function viewOf(frame: Frame, points: readonly Point[]): View {
  const box = boundsOf(Float32Array.from(points.flatMap(({ x, y }) => [x, y])));
  const near = frameFor({ width: frame.width * 0.75, height: frame.height * 0.75 }, box, frame.margin);
  return { ...home(near), zoom: clamp(near.unit / frame.unit, 1, 12) };
}

/** Whether two views look the same: less than half a pixel apart. */
export const isAt = (view: View, other: View, { unit }: Frame): boolean => (
  view.zoom === other.zoom && Math.abs(view.x - other.x) < 0.5 / unit && Math.abs(view.y - other.y) < 0.5 / unit
);

export const isHome = (view: View, frame: Frame): boolean => isAt(view, home(frame), frame);

/** The same view if a map point can be seen well in it; else moved just far enough that it can. */
export function nudgeTo(view: View, frame: Frame, point: Point): View {
  const { x, y } = toScreen(transformOf(view, frame), point);
  const [across, down] = [frame.margin.x - 1, frame.margin.y - 1]; // with everything in view, the outermost dots lie on the margin itself
  const [dx, dy] = [clamp(x, across, frame.width - across) - x, clamp(y, down, frame.height - down) - y];
  return dx || dy ? panBy(view, frame, dx, dy) : view;
}

/** The dot closest to a map point, if one is within `reach` map units of it; else -1. */
export function nearestTo(points: Float32Array, ids: ArrayLike<number>, { x, y }: Point, reach = Infinity): number {
  let best = -1;
  let least = reach * reach;
  for (let i = 0; i < ids.length; i++) {
    const dx = points[2 * ids[i]] - x;
    const dy = points[2 * ids[i] + 1] - y;
    const distance = dx * dx + dy * dy;
    if (distance < least || (distance === least && (best < 0 || ids[i] < best))) {
      least = distance;
      best = ids[i];
    }
  }
  return best;
}

/** The dot a press at a screen point is meant for: the closest within `reach` pixels; else -1. */
export function dotAt(points: Float32Array, ids: ArrayLike<number>, transform: Transform, at: Point, reach: number): number {
  return nearestTo(points, ids, toMap(transform, at), reach / transform.scale);
}

/**
 * Every dot that lies on the same spot as this one, lowest number first: text that repeats gives the same vector. Those that
 * were `found` are not among them, unless it is this one, because they are parted.
 */
export function pileAt(points: Float32Array, ids: ArrayLike<number>, id: number, found: ReadonlySet<number>): number[] {
  const pile: number[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (ids[i] !== id && found.has(ids[i])) continue;
    if (points[2 * ids[i]] === points[2 * id] && points[2 * ids[i] + 1] === points[2 * id + 1]) pile.push(ids[i]);
  }
  return pile.sort((a, b) => a - b);
}

export type Direction = "left" | "right" | "up" | "down";

/** The next dot from this one in a direction: the nearest that lies more that way than sideways, or else the nearest that lies that way at all. */
export function dotTowards(points: Float32Array, ids: ArrayLike<number>, from: number, direction: Direction): number {
  let best = from;
  let least = Infinity;
  for (let i = 0; i < ids.length; i++) {
    const dx = points[2 * ids[i]] - points[2 * from];
    const dy = points[2 * ids[i] + 1] - points[2 * from + 1];
    const [along, sideways] = direction === "right" ? [dx, dy] : direction === "left" ? [-dx, dy] : direction === "up" ? [dy, dx] : [-dy, dx];
    if (along <= 0) continue;
    const off = Math.abs(sideways);
    const cost = off <= along ? along + off : 1e6 + along + 4 * off;
    if (cost < least) {
      least = cost;
      best = ids[i];
    }
  }
  return best;
}

/**
 * Which dots to draw when there are more than can be told apart: `most` of them chosen evenly by lot, always the same
 * ones, and every one of `keep` (the passages a question found) besides. In ascending order.
 */
export function sampleIds(count: number, most: number, keep: Iterable<number> = []): Int32Array {
  if (count <= most) return Int32Array.from({ length: count }, (_, i) => i);
  const chosen = new Uint8Array(count);
  const next = rng(1);
  for (let i = 0, left = most; left > 0; i++) {
    if (next() * (count - i) < left) {
      chosen[i] = 1;
      left--;
    }
  }
  for (const id of keep) if (id >= 0 && id < count) chosen[id] = 1;
  const ids = new Int32Array(chosen.reduce((n, c) => n + c, 0));
  for (let i = 0, at = 0; i < count; i++) if (chosen[i]) ids[at++] = i;
  return ids;
}

/** The same dots in an order that has nothing to do with their files, so that no file always lies on top of the others. */
export function mixed(ids: Int32Array): Int32Array {
  const key = (id: number) => Math.imul(id + 1, 0x9e3779b1) >>> 0;
  return ids.slice().sort((a, b) => key(a) - key(b));
}

/** A part of the room there is for each: smaller the more are drawn, but never below `least` or above `most`, and up to half as large again when looked at from close by. */
const fitted = (part: number, least: number, most: number, drawn: number, { width, height }: Size, zoom: number): number =>
  Math.min(clamp(part * Math.sqrt((width * height) / Math.max(drawn, 1)), least, most) * zoom ** 0.25, 1.5 * most);

/** How large to draw a dot, from its middle to its edge. */
export const dotRadius = (drawn: number, size: Size, zoom: number): number => fitted(0.16, 2, 5, drawn, size, zoom);

/** How large to draw the centre of a cell, from its middle to a corner. */
export const centreSize = (drawn: number, size: Size, zoom: number): number => fitted(0.06, 2.75, 6, drawn, size, zoom);

/** How many links can be told apart on a map of this size. */
export const linksThatFit = ({ width, height }: Size): number => clamp((width * height) / 170, 500, 3200);

/** Something round on the map: from its middle, `reach` is as far as nothing else may come. */
export type Round = Point & { reach: number };

/**
 * Where to put round marks so that none covers another: each stays on its own dot if it can, and is moved aside, as little as
 * it must, if it cannot. None may cover any of `off` either, and those stay (the question). None is moved up or down out of
 * `within`, where the controls are, unless its own dot is there: it goes to the side instead.
 */
export function spread(dots: readonly Round[], off: readonly Round[] = [], within?: { top: number; bottom: number }): Point[] {
  const placed = dots.map(({ x, y }) => ({ x, y }));
  for (let round = 0; round < 150; round++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      for (const circle of off) moved = part(placed[i], circle, dots[i].reach + circle.reach, i, 0) || moved;
      for (let j = i + 1; j < placed.length; j++) moved = part(placed[i], placed[j], dots[i].reach + dots[j].reach, j, 0.5) || moved;
      if (within) moved = keepIn(placed[i], Math.min(dots[i].y, within.top), Math.max(dots[i].y, within.bottom), i) || moved;
    }
    if (!moved) break;
  }
  return placed;
}

/** From the edge of a dot that was found to the ring around it. */
export const RING = 2.5;
/** From the edge of a dot to the middle of the small number beside it. */
export const BESIDE = 11;
/** The width of a small number, with a little room. */
export const NUMBER = 18;
/** What the question takes up, from its middle to its edge. */
const QUESTION = 12;
/** Where a number can stand beside its dot: at the back of it as seen from the question, then further and further round. */
const TURNS = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8].map((eighths) => (eighths * Math.PI) / 8);

/**
 * Where the dots of what was found are drawn, each `radius` large and with a ring around it, and the small number beside each.
 * A dot is where its passage is, unless another of them, the question or the centre of a cell is there too: then it stands
 * beside it. A number is on the far side of the question, or else where nothing is in its way.
 */
export function placeMarks(
  spots: ReadonlyArray<Point & { radius: number }>, asked: Point | null, centres: readonly Round[] = [], within?: { top: number; bottom: number },
): { dots: Point[]; numbers: Point[] } {
  const question = (more: number) => (asked ? [{ ...asked, reach: QUESTION + more }] : []);
  const dots = spread(spots.map(({ x, y, radius }) => ({ x, y, reach: radius + RING + 1 })), [...question(0), ...centres], within);
  const taken: Round[] = [...question(3), ...centres];
  const numbers = dots.map((dot, i) => {
    const way = asked ? Math.atan2(dot.y - asked.y, dot.x - asked.x) : -Math.PI / 4;
    const [top, bottom] = within ? [Math.min(dot.y, within.top), Math.max(dot.y, within.bottom)] : [-Infinity, Infinity];
    // Further from every other dot than from its own, so that nobody takes it for another's.
    const around = dots.map((other, j) => ({ ...other, reach: spots[j].radius + (j === i ? 1 : 3) }));
    const covers = (place: Point) => [...around, ...taken].reduce((sum, one) => sum + Math.max(one.reach + NUMBER / 2 - Math.hypot(one.x - place.x, one.y - place.y), 0), 0)
      + dots.filter((other, j) => j !== i && passes(dot, place, other) < spots[j].radius + RING).length * NUMBER;
    const places = [0, 0.5, 1, 1.5, 2].flatMap((further) => TURNS.map((turn) => {
      const far = spots[i].radius + BESIDE + further * NUMBER;
      return { x: dot.x + Math.cos(way + turn) * far, y: clamp(dot.y + Math.sin(way + turn) * far, top, bottom) };
    }));
    const free = places.find((place) => covers(place) < 0.01) ?? places.reduce((a, b) => (covers(b) < covers(a) ? b : a));
    taken.push({ ...free, reach: NUMBER / 2 });
    return free;
  });
  return { dots, numbers };
}

/** How near a line from one point to another comes to a third. */
function passes(from: Point, to: Point, by: Point): number {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const share = clamp(((by.x - from.x) * dx + (by.y - from.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(from.x + share * dx - by.x, from.y + share * dy - by.y);
}

/** A map narrower than this (34rem, as in the classes) has its controls above and below the dots instead of beside them. */
export const WIDE = 544;
/** The room for the controls: above and below on a narrow map, on the right of a wide one. */
const CONTROLS = 66;
/** How far dots and numbers stay from the upper and the lower end of a narrow map: half a number clear of the controls. */
export const CLEAR = CONTROLS + 10;
/** How large a card is on a wide map. The height is a guess, as it depends on the passage. */
const CARD: Size = { width: 280, height: 200 };

/**
 * Where to put the card of a dot, as CSS. It never covers the dot itself or leaves the frame: with more to say than there
 * is room for, it scrolls. On a wide map it stands above, below, to the right or to the left of the dot. On a narrow one
 * it lies across the upper or the lower end, over the controls if need be. Of these it goes where it has the room and
 * covers the fewest of `marks`.
 */
export function cardBeside({ x, y }: Point, { width, height }: Size, marks: readonly Point[]): { left: number; width: number; maxHeight: number } & ({ top: number } | { bottom: number }) {
  type Place = { left: number; hangs: "top" | "bottom"; off: number; room: number };
  const away = 24;
  const [edge, across, last] = width < WIDE ? [8, width - 16, 8] : [12, CARD.width, width - CONTROLS - CARD.width];
  const left = clamp(x - across / 2, edge, last);
  const beside: Pick<Place, "hangs" | "off"> = y - 40 + CARD.height + edge > height ? { hangs: "bottom", off: edge } : { hangs: "top", off: Math.max(y - 40, edge) };
  const places: Place[] = width < WIDE
    ? [CONTROLS, edge].flatMap((off) => [
      { left, hangs: "top", off, room: y - away - off },
      { left, hangs: "bottom", off, room: height - y - away - off },
    ])
    : [
      { left, hangs: "bottom", off: height - y + away, room: y - away - edge },
      { left, hangs: "top", off: y + away, room: height - y - away - edge },
      ...[x + away, x - away - across].map((left) => ({ left, ...beside, room: height - beside.off - edge })),
    ];
  const cost = ({ left, hangs, off, room }: Place) => {
    const tall = Math.min(CARD.height, room);
    const top = hangs === "top" ? off : height - off - tall;
    const covered = marks.filter((mark) => mark.x > left - 14 && mark.x < left + across + 14 && mark.y > top - 14 && mark.y < top + tall + 14);
    return covered.length + (CARD.height - tall) + (left < edge || left > last ? 1000 : 0);
  };
  const best = places.reduce((least, place) => (cost(place) < cost(least) ? place : least));
  return { left: best.left, width: across, maxHeight: best.room, ...(best.hangs === "top" ? { top: best.off } : { bottom: best.off }) };
}

/** Push `a` (and `b`, by `share` of the way) apart until they are `gap` from each other. Two on one spot part in the direction `turn` gives. */
function part(a: Point, b: Point, gap: number, turn: number, share: number): boolean {
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  if (distance >= gap - 0.01) return false;
  const way = distance > 0.01 ? { x: (a.x - b.x) / distance, y: (a.y - b.y) / distance } : { x: Math.cos(turn * 2.4), y: Math.sin(turn * 2.4) };
  const push = gap - distance;
  a.x += way.x * push * (1 - share);
  a.y += way.y * push * (1 - share);
  if (share > 0) {
    b.x -= way.x * push * share;
    b.y -= way.y * push * share;
  }
  return true;
}

/** Put a mark that was moved past the upper or the lower end back on it, and as far to the side as it was past. */
function keepIn(mark: Point, top: number, bottom: number, turn: number): boolean {
  const y = clamp(mark.y, top, bottom);
  const past = Math.abs(mark.y - y);
  if (past < 0.01) return false;
  mark.x += turn % 2 ? past : -past;
  mark.y = y;
  return true;
}
