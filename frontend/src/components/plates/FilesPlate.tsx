import { arc, joined, line, pair, polygon, type Colour, type Mark, type Point } from "./pen";
import { Plate } from "./Plate";
import { quad, ruled, view } from "./space";

interface Volume {
  width: number;
  height: number;
  depth: number;
  cover: "paper" | "wash" | "cloth";
  /** Where the raised bands lie on the spine, from its foot (0) to its head (1). */
  bands: readonly number[];
  /** The two heights the title stands between. */
  title: readonly [number, number];
  out?: number;
  lean?: number;
}

const VOLUMES: readonly Volume[] = [
  { width: 28, height: 146, depth: 100, cover: "wash", bands: [0.1, 0.3, 0.5, 0.7, 0.88], title: [0.7, 0.88] },
  { width: 28, height: 146, depth: 100, cover: "wash", bands: [0.1, 0.3, 0.5, 0.7, 0.88], title: [0.7, 0.88] },
  { width: 20, height: 126, depth: 90, cover: "cloth", bands: [0.08, 0.92], title: [0.6, 0.84] },
  { width: 35, height: 158, depth: 108, cover: "paper", bands: [0.09, 0.27, 0.45, 0.63, 0.81, 0.93], title: [0.63, 0.81] },
  { width: 32, height: 148, depth: 104, cover: "cloth", bands: [0.1, 0.28, 0.46, 0.64, 0.82, 0.93], title: [0.64, 0.82], out: 54 },
  { width: 22, height: 132, depth: 96, cover: "wash", bands: [0.08, 0.92], title: [0.62, 0.84] },
  { width: 27, height: 152, depth: 102, cover: "paper", bands: [0.1, 0.32, 0.54, 0.76, 0.92], title: [0.76, 0.92] },
  { width: 23, height: 134, depth: 96, cover: "wash", bands: [0.1, 0.36, 0.64, 0.9], title: [0.64, 0.9], lean: 13 },
];

const place = view(-27, 14, 91, 152);

/** How far round its back a volume is bound, in radians to each side. */
const ROUND = 1.15;

function draw(): Mark[] {
  const marks: Mark[] = [];
  const fill = (d: string, colour: Colour, width?: number, stroke?: Colour) => marks.push({ d, fill: colour, width, stroke });
  const lines = (d: string, width: number, stroke: Colour) => marks.push({ d, width, stroke });

  /* Where each volume stands. */
  let edge = 0;
  const standing = VOLUMES.map((volume) => {
    const angle = ((volume.lean ?? 0) * Math.PI) / 180;
    const from = edge + volume.height * Math.sin(angle);
    edge = from + volume.width * Math.cos(angle) + 0.6;
    return { ...volume, angle, from, out: volume.out ?? 0 };
  });

  /* The shelf: its top, its moulded front, its end in shade, and what the volumes throw on it. */
  const [left, right, front] = [-24, edge + 34, 142];
  const end = quad(place, [right, 0, front], [right, 0, 0], [right, -14, 0], [right, -14, front]);
  const face = quad(place, [left, 0, front], [right, 0, front], [right, -14, front], [left, -14, front]);
  fill(polygon(quad(place, [left, 0, 0], [right, 0, 0], [right, 0, front], [left, 0, front])), "paper", 1.1);
  fill(polygon(face), "paper", 1.2);
  fill(polygon(end), "wash", 1.2);
  lines(ruled(end, 5) + ruled(face, 3, { from: 0.6 }), 0.7, "shade");
  lines(line(...place(left, -4.5, front), ...place(right, -4.5, front)), 0.8, "line");
  for (const { from, width, depth, out, lean } of standing) {
    const x = from + width;
    if (out) lines(ruled(quad(place, [x, 0, 98], [x + 26, 0, 98], [x + 18, 0, depth + out - 14], [x, 0, depth + out - 2]), 13), 0.7, "shade");
    if (lean) lines(ruled(quad(place, [from + 4, 0, 4], [x + 13, 0, 4], [x + 18, 0, depth - 6], [from + 4, 0, depth + 2]), 24), 0.7, "shade");
  }

  for (const { width: w, height: h, depth: d, cover, bands, title: [low, high], out, angle, from } of standing) {
    /** A point of this volume: across its back, up, and from its fore edge to its spine. */
    const on = (x: number, y: number, z: number): Point =>
      place(from + x * Math.cos(angle) - y * Math.sin(angle), y * Math.cos(angle) + x * Math.sin(angle), z + out);
    /** Across the rounded back, `t` from -1 to 1. */
    const back = (t: number, y: number): Point =>
      on((w / 2) * (1 + Math.sin(t * ROUND) / Math.sin(ROUND)), y, d + (w * 0.2 * (Math.cos(t * ROUND) - Math.cos(ROUND))) / (1 - Math.cos(ROUND)));
    const across = (y: number, t0 = -1, t1 = 1, moves = true) => arc((t) => back(t, y), t0, t1, moves, 2);
    const strip = (y0: number, y1: number, t = 1) => `${across(y0, -t, t)}L${pair(back(t, y1))}${across(y1, t, -t, false)}Z`;
    const graver = cover === "cloth" ? "foil" : "shade";

    /* The side, turned from the light. */
    const side = quad(on, [w, 0, d], [w, h, d], [w, h, 0], [w, 0, 0]);
    fill(polygon(side), cover, 1.1, "line");
    lines(ruled(side, Math.round(d / (cover === "cloth" ? 8 : 3.7)), { from: 0.04 }), cover === "cloth" ? 0.5 : 0.7, graver);
    /* The head: two boards and the leaves between them. */
    fill(`${line(...on(0, h, 0), ...on(w, h, 0))}L${pair(back(1, h))}${across(h, 1, -1, false)}Z`, cover, 1.1, "line");
    const leaves = quad(on, [2.6, h, 3], [2.6, h, d - 1], [w - 2.6, h, d - 1], [w - 2.6, h, 3]);
    fill(polygon(leaves), "paper", 0.8, "line");
    lines(ruled(leaves, Math.round(w / 5)), 0.5, "shade");
    /* The back, with its shade, its bands and its title. */
    fill(strip(0, h), cover, 1.2, "line");
    lines([0.5, 0.64, 0.76, 0.86, 0.94].map((t) => line(...back(t, 1), ...back(t, h - 1))).join(""), 0.65, graver);
    fill(strip(h * low + 4, h * high - 4, 0.8), cover === "cloth" ? "paper" : "cloth");
    const middle = (h * (low + high)) / 2;
    lines(across(middle + 3.2, -0.55, 0.55) + across(middle - 1.8, -0.35, 0.35), 1, cover === "cloth" ? "line" : "foil");
    lines(bands.map((band) => across(h * band - 1.3) + across(h * band + 1.3)).join(""), 0.8, cover === "cloth" ? "foil" : "line");
  }
  return joined(marks);
}

const marks = draw();

/** A short row of bound volumes on a shelf, one of them pulled half out. */
export function FilesPlate({ className }: { className?: string }) {
  return <Plate width={350} height={228} marks={marks} className={className} />;
}
