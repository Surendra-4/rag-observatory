import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { indexInk, indexShape } from "@/components/charts/indexKinds";
import { markInk, markShape, type Mark } from "@/components/findings/looks";
import { FAMILIES } from "@/lib/lab/recipes";

type Point = [x: number, y: number];

const EVERY = FAMILIES.flatMap(({ kinds }) => kinds);

/** The outlines a path draws, with every arc as short straight pieces. For the commands the shapes use, and arcs of circles. */
function outlines(path: string): Point[][] {
  const drawn: Point[][] = [];
  let at: Point = [0, 0];
  const to = (point: Point) => { drawn.at(-1)!.push(point); at = point; };
  for (const [, command, rest] of path.matchAll(/([MLHVAaZ])([^MLHVAaZ]*)/g)) {
    const n = (rest.match(/-?(\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    if (command === "M") drawn.push([]);
    if (command === "M" || command === "L") for (let i = 0; i < n.length; i += 2) to([n[i], n[i + 1]]);
    if (command === "H") n.forEach((x) => to([x, at[1]]));
    if (command === "V") n.forEach((y) => to([at[0], y]));
    if (command === "A" || command === "a") {
      const [x0, y0] = at;
      const [r, , , large, sweep] = n;
      const [x, y] = command === "a" ? [x0 + n[5], y0 + n[6]] : [n[5], n[6]];
      const chord = Math.hypot(x - x0, y - y0);
      const aside = ((large === sweep ? -1 : 1) * Math.sqrt(Math.max(r ** 2 - chord ** 2 / 4, 0))) / chord;
      const [cx, cy] = [(x0 + x) / 2 + aside * (y0 - y), (y0 + y) / 2 + aside * (x - x0)];
      const from = Math.atan2(y0 - cy, x0 - cx);
      let turn = Math.atan2(y - cy, x - cx) - from;
      if (sweep && turn < 0) turn += 2 * Math.PI;
      if (!sweep && turn > 0) turn -= 2 * Math.PI;
      for (let i = 1; i <= 24; i++) to([cx + r * Math.cos(from + (turn * i) / 24), cy + r * Math.sin(from + (turn * i) / 24)]);
    }
  }
  return drawn;
}

const edgesOf = (path: string) => outlines(path).flatMap((points) => points.map((point, i): [Point, Point] => [point, points[(i + 1) % points.length]]));

function away([x, y]: Point, [[ax, ay], [bx, by]]: [Point, Point]): number {
  const long = (bx - ax) ** 2 + (by - ay) ** 2;
  const along = long && Math.min(Math.max(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / long, 0), 1);
  return Math.hypot(ax + along * (bx - ax) - x, ay + along * (by - ay) - y);
}

/** How many samples each way there are in a pixel. */
const FINE = 4;

/** How much of each pixel a mark covers when it is drawn so many pixels wide, as `MarkPaths` draws it: its outline 2 wide of 16, and what is filled. */
function covered(shape: string, ink: string | null, size: number): number[] {
  const [outline, filled] = [edgesOf(shape), ink === null ? [] : edgesOf(ink)];
  // How often the outlines go round a point: once one way and once the other is a hole.
  const within = ([x, y]: Point) => filled.reduce((sum, [[ax, ay], [bx, by]]) => (ay <= y === by <= y || ax + ((y - ay) / (by - ay)) * (bx - ax) < x ? sum : sum + Math.sign(by - ay)), 0) !== 0;
  return Array.from({ length: size ** 2 }, (_, pixel) => {
    let hit = 0;
    for (let sample = 0; sample < FINE ** 2; sample++) {
      const at = (step: number, part: number) => ((step + (part + 0.5) / FINE) / size) * 16 - 8;
      const point: Point = [at(pixel % size, sample % FINE), at(Math.floor(pixel / size), Math.floor(sample / FINE))];
      if (within(point) || outline.some((edge) => away(point, edge) < 1)) hit++;
    }
    return hit / FINE ** 2;
  });
}
const drawn = (kind: (typeof EVERY)[number], size: number) => covered(indexShape(kind), indexInk(kind), size);

/** How much of what two marks cover together is covered by only one of them: by their shape, by their shade, or by both. */
function difference(a: number[], b: number[]): number {
  const both = a.reduce((sum, share, i) => sum + Math.min(share, b[i]), 0);
  return 1 - both / a.reduce((sum, share, i) => sum + Math.max(share, b[i]), 0);
}

/** How large the marks are where they are smallest and largest, in pixels of a screen that has one for each point. */
const PLACES: Array<[where: string, pixels: number]> = [
  ["on a line of a chart in Findings", 9],
  ["beside its name there, and in the legend over it", 10],
  ["in a row of a table, on a phone too", 15],
  ["in a list and in the lab", 16],
  ["in the benchmark's chart", 19],
  ["the best trade in that chart", 25],
];

describe("the marks of the kinds of index", () => {
  it.each(EVERY)("%s fills the box of a mark and stays in it", (kind) => {
    const points = outlines(indexShape(kind)).flat();
    const reach = (axis: 0 | 1) => [Math.min(...points.map((point) => point[axis])) - 1, Math.max(...points.map((point) => point[axis])) + 1];
    const [[left, right], [top, bottom]] = [reach(0), reach(1)];
    expect(Math.min(left, top)).toBeGreaterThanOrEqual(-7.5);
    expect(Math.max(right, bottom)).toBeLessThanOrEqual(7.5);
    expect(Math.min(right - left, bottom - top)).toBeGreaterThanOrEqual(10.5);
    // In the middle of its line of text, give or take the pixel by which a triangle looks right.
    expect(Math.abs(left + right)).toBeLessThan(0.2);
    expect(Math.abs(top + bottom)).toBeLessThan(2.5);
  });

  // No colour tells the kinds apart, so nobody has to see one: this is the whole of the promise, for every eye and in both themes.
  it.each(PLACES)("differ, each from every other, by a quarter of what they cover %s", (_, size) => {
    const seen = EVERY.map((kind) => ({ kind, mark: drawn(kind, size) }));
    seen.forEach((one, i) => {
      for (const other of seen.slice(i + 1)) expect(difference(one.mark, other.mark), `${one.kind} and ${other.kind}`).toBeGreaterThanOrEqual(0.25);
    });
  });

  it("differ as much from the marks of what is no index, beside which they stand in Findings", () => {
    const others = (["star", "hourglass", "chevron", "bar", "moon"] satisfies Mark[]).map((mark) => ({ mark, seen: covered(markShape(mark), markInk(mark), 10) }));
    for (const kind of EVERY) for (const { mark, seen } of others) expect(difference(drawn(kind, 10), seen), `${kind} and ${mark}`).toBeGreaterThanOrEqual(0.25);
  });

  it("have the shade of the idea they rest on: solid, open where less is kept of each vector, half and half where both are done", () => {
    const shade = (kind: (typeof EVERY)[number]) => { const ink = indexInk(kind); return ink === null ? "open" : ink === indexShape(kind) ? "solid" : "half"; };
    const shades = Object.fromEntries(FAMILIES.map(({ id, kinds }) => [id, [...new Set(kinds.map(shade))]]));
    expect(shades).toEqual({ exact: ["solid"], part: ["solid"], links: ["solid"], less: ["open"], both: ["half"], own: ["solid"] });
  });

  it("keep their gaps and holes open", () => {
    const open = (kind: (typeof EVERY)[number], ...at: Point[]) => at.every(([x, y]) => drawn(kind, 16)[(y + 7.5) * 16 + x + 7.5] < 0.5);
    expect(open("imi", [-0.5, 0.5], [0.5, -6.5])).toBe(true);
    expect(open("ivfhnsw", [3.5, 0.5], [-0.5, -3.5])).toBe(true);
    expect(drawn("ivfhnsw", 16)[7 * 16 + 7]).toBeGreaterThan(0.5); // the center in the middle of its ring
    expect(open("lsh", [0.5, 0.5], [-0.5, -0.5])).toBe(true);
    expect(open("hnswpq", [0.5, 3.5], [-4.5, 3.5])).toBe(true);
    expect(open("custom", [0.5, 0.5], [-0.5, 1.5])).toBe(true);
    // What is open, and the half that is not in shade.
    expect(open("pq", [0.5, 0.5], [-2.5, 2.5])).toBe(true);
    expect(open("opq", [0.5, 0.5], [-2.5, 0.5])).toBe(true);
    expect(open("sq", [2.5, 2.5], [3.5, 0.5])).toBe(true);
    expect(open("ivfpq", [-0.5, -0.5], [-2.5, 0.5])).toBe(true);
    expect(open("opqivfpq", [-0.5, 0.5], [-2.5, -0.5])).toBe(true);
  });
});

/** How far apart two colours are (WCAG). */
function contrast(one: number[], other: number[]): number {
  const [dark, light] = [one, other]
    .map((rgb) => rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)))
    .map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b)
    .sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

describe.each([["light", ":root"], ["dark", ".dark"]])("the inks they are drawn in, in the %s theme", (_, selector) => {
  const css = readFileSync(path.resolve(__dirname, "../../../src/app/globals.css"), "utf8");
  const theme = css.slice(css.indexOf(`${selector} {`)).split("}")[0];
  const of = (name: string) => new RegExp(`--${name}: (\\d+ \\d+ \\d+);`).exec(theme)![1].split(" ").map(Number);

  it.each(["ink", "fg-muted", "accent"])("stand out from every ground they can lie on: %s", (ink) => {
    for (const ground of ["bg", "surface", "surface-raised", "sunken"]) expect(contrast(of(ink), of(ground)), ground).toBeGreaterThanOrEqual(3);
  });
});
