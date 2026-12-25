/** What every plate is drawn with: short path data for lines, hatching and curves. No plate needs a script in the browser. */

export type Colour = "line" | "shade" | "paper" | "wash" | "glass" | "pane" | "lens" | "glint" | "cloth" | "foil" | "ray" | "gold";
export type Point = readonly [number, number];

/** One path of a drawing. `fill` is a colour of plates.module.css, or the name of a gradient the plate brings itself. */
export interface Mark {
  d: string;
  stroke?: Colour;
  width?: number;
  fill?: string;
}

/** A tenth of a unit is finer than a screen shows, and keeps the page light. */
export const at = (value: number): string => String(Math.round(value * 10) / 10 || 0);

export const pair = ([x, y]: Point): string => `${at(x)} ${at(y)}`;

export function line(x1: number, y1: number, x2: number, y2: number): string {
  const from = `M${at(x1)} ${at(y1)}`;
  if (at(x1) === at(x2)) return `${from}V${at(y2)}`;
  if (at(y1) === at(y2)) return `${from}H${at(x2)}`;
  return `${from}L${at(x2)} ${at(y2)}`;
}

export const box = (x: number, y: number, width: number, height: number): string =>
  `M${at(x)} ${at(y)}h${at(width)}v${at(height)}h${at(-width)}z`;

export const polygon = (points: readonly Point[]): string => `M${points.map(pair).join("L")}Z`;

/** Lines of one weight across a shape, `gap` apart, clipped to its outline by reckoning, so that they stay sharp at any size. */
export function hatch(shape: readonly Point[], gap: number, degrees = 0, from = 0): string {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const turned = shape.map(([x, y]): Point => [x * c + y * s, y * c - x * s]);
  const heights = turned.map(([, v]) => v);
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  let d = "";
  for (let v = low + gap / 2 + from; v < high; v += gap) {
    const crossings = turned
      .flatMap(([u1, v1], i) => {
        const [u2, v2] = turned[(i + 1) % turned.length];
        return v1 > v === v2 > v ? [] : [u1 + ((v - v1) / (v2 - v1)) * (u2 - u1)];
      })
      .sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const [a, b] = [crossings[i], crossings[i + 1]];
      if (b - a > 0.6) d += line(a * c - v * s, a * s + v * c, b * c - v * s, b * s + v * c);
    }
  }
  return d;
}

/**
 * The part `t0` to `t1` (radians) of a circle seen from anywhere, which is an ellipse, as cubic curves.
 * `place` gives the point at an angle. With `moves` the path starts there, without it the pen is already there.
 * One curve covers up to `most` of the turn: a small arc may take more.
 */
export function arc(place: (t: number) => Point, t0: number, t1: number, moves = true, most = 1.2): string {
  const parts = Math.max(1, Math.ceil(Math.abs(t1 - t0) / most));
  const step = (t1 - t0) / parts;
  const reach = (4 / 3) * Math.tan(step / 4);
  const slope = (t: number): Point => {
    const [a, b] = [place(t - 0.001), place(t + 0.001)];
    return [(b[0] - a[0]) / 0.002, (b[1] - a[1]) / 0.002];
  };
  const round = ([x, y]: Point): Point => [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  let [x, y] = round(place(t0));
  let d = moves ? `M${at(x)} ${at(y)}` : "";
  for (let i = 0; i < parts; i++) {
    const [a, b] = [t0 + i * step, t0 + (i + 1) * step];
    const [p, q, m, n] = [place(a), round(place(b)), slope(a), slope(b)];
    const c1 = [p[0] + reach * m[0] - x, p[1] + reach * m[1] - y];
    const c2 = [q[0] - reach * n[0] - x, q[1] - reach * n[1] - y];
    d += `c${[...c1, ...c2, q[0] - x, q[1] - y].map(at).join(" ")}`;
    [x, y] = q;
  }
  return d;
}

/** The star of the site: four long points, four short. */
export function star(x: number, y: number, size: number): string {
  const points = Array.from({ length: 16 }, (_, i): Point => {
    const reach = size * (i % 2 ? 0.24 : i % 4 ? 0.56 : 1);
    const angle = (i * Math.PI) / 8 - Math.PI / 2;
    return [x + reach * Math.cos(angle), y + reach * Math.sin(angle)];
  });
  return polygon(points);
}

/** Paths that follow each other in the same line become one, so that a page holds few elements. */
export function joined(marks: readonly Mark[]): Mark[] {
  const out: Mark[] = [];
  for (const mark of marks) {
    const last = out.at(-1);
    if (!mark.d) continue;
    if (last && !last.fill && !mark.fill && last.stroke === mark.stroke && last.width === mark.width) last.d += mark.d;
    else out.push({ ...mark });
  }
  return out;
}

/** A smooth line through a few points. */
export function smooth(points: readonly Point[], moves = true): string {
  let d = moves ? `M${pair(points[0])}` : "";
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b, c, e] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    d += `C${pair([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6])} ${pair([c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6])} ${pair(c)}`;
  }
  return d;
}
