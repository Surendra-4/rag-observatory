import type { Point } from "./pen";
import { line } from "./pen";

export type Place = (x: number, y: number, z: number) => Point;

/**
 * Things in space, seen from far away: x to the right, y up, z towards the reader. A negative `yaw` shows the right side of
 * a thing, `pitch` is how far one looks down on it, in degrees. `x0`, `y0` is where the point 0, 0, 0 lies on the plate.
 */
export function view(yaw: number, pitch: number, x0: number, y0: number, scale = 1): Place {
  const [a, p] = [(yaw * Math.PI) / 180, (pitch * Math.PI) / 180];
  const [ca, sa, cp, sp] = [Math.cos(a), Math.sin(a), Math.cos(p), Math.sin(p)];
  return (x, y, z) => [x0 + scale * (x * ca + z * sa), y0 + scale * ((z * ca - x * sa) * sp - y * cp)];
}

export type Quad = readonly [Point, Point, Point, Point];

const between = ([x1, y1]: Point, [x2, y2]: Point, t: number): Point => [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];

/**
 * `count` lines on a face, each running like its first side (from the first corner to the second) and stepping towards
 * the opposite one, from `from` to `to` of the way. `ragged` lets the lines end unevenly, as a graver leaves them.
 */
export function ruled([a, b, c, d]: Quad, count: number, { from = 0, to = 1, start = 0, end = 1, ragged = 0 } = {}): string {
  let path = "";
  for (let i = 0; i < count; i++) {
    const t = from + ((to - from) * (i + 0.5)) / count;
    const [p, q] = [between(a, d, t), between(b, c, t)];
    const short = ragged * (((i * 37) % 11) / 11);
    path += line(...between(p, q, start + short), ...between(p, q, end));
  }
  return path;
}

export const quad = (place: Place, ...corners: readonly [Corner, Corner, Corner, Corner]): Quad =>
  [place(...corners[0]), place(...corners[1]), place(...corners[2]), place(...corners[3])];

type Corner = readonly [number, number, number];
