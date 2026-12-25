import { arc, joined, line, pair, polygon, smooth, type Colour, type Mark, type Point } from "./pen";
import { Plate } from "./Plate";
import { quad, ruled, view } from "./space";

/** One page of the notebook: its width, its length, and how it lies: up from the fold, then gently down to its edge. */
const WIDTH = 116;
const LENGTH = 152;
const rise = (s: number) => 3 + 12 * (1 - Math.exp(-6 * s)) * (1 - 0.5 * s * s);

const PITCH = 47;
const YAW = -16;
const place = view(YAW, PITCH, 187, 42, 1.13);

/** What the chart says, from 0 to 1 both ways: much is found early, and little more by waiting. */
const FOUND: readonly Point[] = [[0.05, 0.12], [0.16, 0.45], [0.29, 0.66], [0.45, 0.79], [0.66, 0.87], [0.93, 0.92]];
const CHOSEN = 3;

function draw(): Mark[] {
  const marks: Mark[] = [];
  const fill = (d: string, colour: Colour, width?: number, stroke?: Colour) => marks.push({ d, fill: colour, width, stroke });
  const lines = (d: string, width: number, stroke: Colour) => marks.push({ d, width, stroke });
  const steps = (from: number, to: number, count: number) => Array.from({ length: count + 1 }, (_, i) => from + ((to - from) * i) / count);

  /** A point of a page: `s` from the fold to its outer edge, `t` from its head to its foot, `up` how much of the pages under it are there. */
  const page = (side: 1 | -1) => (s: number, t: number, up = 1): Point => place(side * s * WIDTH, 2.5 + (rise(s) - 2.5) * up, t * LENGTH);

  /* The cover, and what it throws on the table. */
  const [w, l] = [WIDTH + 5, LENGTH + 5];
  lines(ruled(quad(place, [w, -3, 10], [w, -3, l], [w + 12, -3, l + 9], [w + 12, -3, 18]), 5) + ruled(quad(place, [-w + 8, -3, l], [w, -3, l], [w + 12, -3, l + 9], [-w + 16, -3, l + 9]), 4), 0.7, "shade");
  fill(polygon(quad(place, [-w, 0, -5], [w, 0, -5], [w, 0, l], [-w, 0, l])), "cloth", 1.2, "line");
  fill(polygon(quad(place, [-w, 0, l], [w, 0, l], [w, -3, l], [-w, -3, l])) + polygon(quad(place, [w, 0, l], [w, 0, -5], [w, -3, -5], [w, -3, l])), "cloth", 1.2, "line");

  for (const side of [-1, 1] as const) {
    const on = page(side);
    /* The edges of the pages below: at the foot, and at the right. */
    const foot = (up: number, back = false, moves = true) => smooth(steps(back ? 1 : 0, back ? 0 : 1, 7).map((s) => on(s, 1, up)), moves);
    fill(`${foot(1)}L${pair(on(1, 1, 0))}L${pair(on(0, 1, 0))}Z`, "wash", 1.1);
    lines([0.2, 0.4, 0.6, 0.8].map((up) => foot(up)).join(""), 0.6, "shade");
    if (side === 1) {
      const edge = [on(1, 1, 1), on(1, 0, 1), on(1, 0, 0), on(1, 1, 0)] as const;
      fill(polygon(edge), "wash", 1.1);
      lines(ruled(edge, 3), 0.6, "shade");
    }
    /* The page itself. */
    const across = (t: number, s0: number, s1: number, count = 6) => smooth(steps(s0, s1, count).map((s) => on(s, t)));
    fill(`${across(0, 0, 1)}L${pair(on(1, 1))}${foot(1, true, false)}Z`, "paper", 1.2);
    /* Shade where it goes down into the fold: more on the page that turns from the light. */
    const folds = side === -1 ? [0.012, 0.03, 0.05, 0.073, 0.1, 0.13, 0.165, 0.21] : [0.015, 0.04, 0.075];
    lines(folds.map((s, i) => line(...on(s, 0.005 + i * 0.004), ...on(s, 0.995 - ((i * 5) % 7) * 0.012))).join(""), 0.65, "shade");

    if (side === -1) {
      /* Notes: a heading, then lines of words. */
      lines(across(0.12, 0.86, 0.42), 2.2, "line");
      const words = [[0.88, 0.7, 0.67, 0.52, 0.49, 0.27], [0.88, 0.78, 0.75, 0.5, 0.47, 0.3], [0.88, 0.62, 0.59, 0.46, 0.43, 0.25], [0.88, 0.74, 0.71, 0.55]];
      const paragraph = (from: number) => words.flatMap((row, i) => [0, 2, 4].filter((k) => row[k + 1] !== undefined).map((k) => across(from + i * 0.075, row[k], row[k + 1], 2))).join("");
      lines(paragraph(0.23) + paragraph(0.59), 1, "line");
    } else {
      /* The chart: its frame, light rules, the curve with its points, and the one that was chosen. */
      const [s0, s1, t0, t1] = [0.2, 0.88, 0.1, 0.56];
      const inChart = ([x, y]: Point): Point => on(s0 + (s1 - s0) * x, t1 - (t1 - t0) * y);
      lines([0.25, 0.5, 0.75, 1].map((y) => across(t1 - (t1 - t0) * y, s0, s1, 4)).join(""), 0.5, "shade");
      const under = steps(0.09, 0.93, 26).map((x) => {
        const i = Math.max(1, FOUND.findIndex(([at]) => at >= x));
        const [[xa, ya], [xb, yb]] = [FOUND[i - 1], FOUND[i]];
        return line(...inChart([x, 0]), ...inChart([x, ya + ((yb - ya) * (x - xa)) / (xb - xa) - 0.02]));
      });
      lines(under.join(""), 0.5, "shade");
      lines(`${line(...on(s0, t0 - 0.03), ...on(s0, t1))}${across(t1, s0, s1 + 0.03, 5)}`, 1.2, "line");
      lines(smooth(FOUND.map(inChart)), 1.6, "line");
      const dot = (point: Point, r: number) => {
        const [x, y] = inChart(point);
        return `${arc((a) => [x + r * Math.cos(a), y + r * 0.86 * Math.sin(a)], 0, 2 * Math.PI, true, 1.6)}Z`;
      };
      fill(FOUND.filter((_, i) => i !== CHOSEN).map((point) => dot(point, 2)).join(""), "paper", 1.1, "line");
      fill(dot(FOUND[CHOSEN], 3.6), "cloth", 1, "line");
      lines(across(0.67, 0.2, 0.62, 3) + across(0.745, 0.2, 0.5, 3) + across(0.82, 0.2, 0.42, 2), 1, "line");
    }
  }

  /* The pencil lies on the right page and runs out over its corner: a hexagon in section, sharpened, its lead towards the chart. */
  const end: readonly number[] = [WIDTH + 34, 15, LENGTH + 24];
  const tip: readonly number[] = [WIDTH * 0.62, 15.5, LENGTH * 0.67];
  const run = tip.map((v, i) => v - end[i]);
  const size = Math.hypot(...run);
  const d = run.map((v) => v / size);
  const flat = [d[2], 0, -d[0]].map((v) => v / Math.hypot(d[0], d[2]));
  const over = [d[1] * flat[2] - d[2] * flat[1], d[2] * flat[0] - d[0] * flat[2], d[0] * flat[1] - d[1] * flat[0]].map((v, _, all) => v * Math.sign(all[1]));
  /** A point of the pencil: how far from its end, how far round it, how thick it is there. */
  const wood = (along: number, turn: number, r: number): Point => {
    const [x, y, z] = [0, 1, 2].map((i) => end[i] + d[i] * along + r * (Math.cos(turn) * flat[i] + Math.sin(turn) * over[i]));
    return place(x, y, z);
  };
  const toReader = [-Math.sin((YAW * Math.PI) / 180) * Math.cos((PITCH * Math.PI) / 180), Math.sin((PITCH * Math.PI) / 180), Math.cos((YAW * Math.PI) / 180) * Math.cos((PITCH * Math.PI) / 180)];
  const R = 4.6;
  const cone = size - 21;
  const [near, far] = [place(tip[0] + 1, 11.5, tip[2] + 1), place(WIDTH - 2, 9.5, LENGTH - 9)];
  lines(ruled([near, far, place(WIDTH - 7, 9.5, LENGTH - 5), place(tip[0] + 1, 11.5, tip[2] + 6)], 4), 0.7, "shade");
  const facets = steps(0, 300, 5)
    .map((degrees) => (degrees * Math.PI) / 180)
    .filter((turn) => [0, 1, 2].reduce((sum, i) => sum + toReader[i] * (Math.cos(turn + Math.PI / 6) * flat[i] + Math.sin(turn + Math.PI / 6) * over[i]), 0) > 0);
  /* A white line around it, so that it stands off from the dark cover. */
  const [first, last] = [facets[0], facets[facets.length - 1] + Math.PI / 3];
  marks.push({ d: polygon([wood(0, first, R), wood(cone, first, R), wood(size, 0, 0), wood(cone, last, R), wood(0, last, R)]), width: 3.4, stroke: "paper" });
  for (const turn of facets) {
    const next = turn + Math.PI / 3;
    fill(polygon([wood(cone, turn, R), wood(cone, next, R), wood(size, turn, 0)]), "wash", 0.9, "line");
    const middle = wood(cone + 5, turn + Math.PI / 6, R * 0.74);
    const body = [wood(15, turn, R), wood(cone, turn, R)];
    fill(`M${pair(body[0])}L${pair(body[1])}Q${pair(middle)} ${pair(wood(cone, next, R))}L${pair(wood(15, next, R))}Z`, "cloth", 0.6, "foil");
    fill(polygon([wood(6, turn, R + 0.3), wood(15, turn, R + 0.3), wood(15, next, R + 0.3), wood(6, next, R + 0.3)]), "paper", 0.9, "line");
    fill(polygon([wood(0, turn, R - 0.3), wood(6, turn, R - 0.3), wood(6, next, R - 0.3), wood(0, next, R - 0.3)]), "wash", 0.9, "line");
    fill(polygon([wood(size - 6, turn, R * 0.29), wood(size - 6, next, R * 0.29), wood(size, turn, 0)]), "cloth", 0.8, "line");
  }
  fill(polygon(steps(0, 300, 5).map((degrees) => wood(0, (degrees * Math.PI) / 180, R - 0.3))), "wash", 0.9, "line");
  return joined(marks);
}

const marks = draw();

/** An open notebook: notes on one page, a small chart on the other, a pencil. */
export function FindingsPlate({ className }: { className?: string }) {
  return <Plate width={344} height={220} marks={marks} className={className} />;
}
