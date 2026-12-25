import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Drawing } from "@/components/learn/drawings/Drawing";
import {
  CELLS, CENTER_LINKS, CENTER_WAY, COMPARED, DIVIDED, LAYERS, LINKED_CELLS, LINKED_CENTERS, QUESTION, TREES, TRUE_NEAREST, VECTORS, WAY,
  cellsSearched, halvesWith, linksOn, nearest, type Area, type Point,
} from "@/components/learn/drawings/plane";
import { stepOf } from "@/components/learn/drawings/Rounded";
import { ANGLES, PLANES, sharedWith, signatureOf } from "@/components/learn/drawings/bits";
import { EVERY_RECIPE, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { SETTINGS } from "@/lib/learn/indexes";
import { MEASURED, MEASURED_TURN } from "@/lib/learn/measured";
import { CHECK_WORDS } from "@/lib/learn/parts";

const sizeOf = (shape: readonly Point[]) => Math.abs(shape.reduce((sum, [x, y], i) => { const [nx, ny] = shape[(i + 1) % shape.length]; return sum + x * ny - nx * y; }, 0)) / 2;

const inside = ([x, y]: Point, shape: readonly Point[]) =>
  shape.reduce((is, [ax, ay], i) => { const [bx, by] = shape[(i + 1) % shape.length]; return (ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !is : is; }, false);

const away = ([x, y]: Point) => Math.hypot(x - QUESTION[0], y - QUESTION[1]);

const HALVES = [1, 2, 3].map(halvesWith);

describe("what the plane is divided into", () => {
  it.each<[string, readonly Area[]]>([
    ["the cells of Clusters", CELLS], ["the cells of Clusters via a graph", LINKED_CELLS],
    ...HALVES.map(({ cells }): [string, readonly Area[]] => [`${cells.length} cells of Two-part clusters`, cells]),
    ...TREES.map((leaves, i): [string, readonly Area[]] => [`the leaves of tree ${i + 1}`, leaves]),
  ])("%s fill it and do not overlap, and each has the vectors that lie in it", (_, areas) => {
    expect(areas.reduce((sum, { shape }) => sum + sizeOf(shape), 0)).toBeCloseTo(sizeOf(DIVIDED), 5);
    for (const [vector, place] of VECTORS.entries()) expect(areas.filter(({ shape }) => inside(place, shape))).toEqual(areas.filter(({ vectors }) => vectors.includes(vector)));
    expect(areas.flatMap(({ vectors }) => vectors)).toHaveLength(VECTORS.length);
  });

  it("passes over cells that no vector is in, though they are near", () => {
    const { pairs, cells } = HALVES[2];
    expect(cells[nearest(pairs, QUESTION)[0]].vectors).toEqual([]);
    expect(cellsSearched(pairs, cells, 5).filter((cell) => !cells[cell].vectors.length)).toEqual([]);
  });

  it("opens the leaf of each tree that the question lies in", () => {
    for (const leaves of TREES) expect(leaves.filter(({ opened }) => opened)).toEqual(leaves.filter(({ shape }) => inside(QUESTION, shape)));
  });
});

describe("a way along links", () => {
  /** From link to link, always nearer to the question, and to an end where no link leads nearer. */
  const expectAWay = (way: readonly number[], points: readonly Point[], links: ReturnType<typeof linksOn>) => {
    const linked = (a: number, b: number) => links.some((link) => link.includes(a) && link.includes(b));
    for (const [i, one] of way.entries()) {
      if (i === 0) continue;
      expect(linked(way[i - 1], one)).toBe(true);
      expect(away(points[one])).toBeLessThan(away(points[way[i - 1]]));
    }
    const end = way[way.length - 1];
    expect(points.filter((point, one) => linked(end, one) && away(point) < away(points[end]))).toEqual([]);
  };

  it("leads over every layer of the graph, and down where no link leads nearer", () => {
    for (const [layer, way] of WAY.entries()) {
      expectAWay(way, VECTORS, linksOn(layer));
      expect(way.filter((vector) => !LAYERS[layer].includes(vector))).toEqual([]);
      if (layer > 0) expect(way[0]).toBe(WAY[layer - 1].at(-1));
    }
  });

  it("leads over the centers to the nearest of them", () => {
    expectAWay(CENTER_WAY, LINKED_CENTERS, [...CENTER_LINKS]);
    expect(CENTER_WAY.at(-1)).toBe(nearest(LINKED_CENTERS, QUESTION)[0]);
    expect(CENTER_WAY.length).toBeGreaterThan(3);
  });

  it("has more vectors on every layer than on the one above, and all of them at the bottom", () => {
    expect(LAYERS.slice(1).filter((layer, i) => layer.length <= LAYERS[i].length || LAYERS[i].some((vector) => !layer.includes(vector)))).toEqual([]);
    expect(LAYERS[LAYERS.length - 1]).toHaveLength(VECTORS.length);
    expect(TRUE_NEAREST.filter((vector) => !COMPARED[LAYERS.length - 1].includes(vector))).toEqual([]);
  });
});

const open = (kind: IndexKind) => render(<Drawing kind={kind} />).container;
const said = () => screen.getByRole("status").textContent;
/** What is said at each value of the only slider there is, from its first to its last. */
function atEach(label: string) {
  const slider = screen.getByLabelText<HTMLInputElement>(label);
  const values = Array.from({ length: (Number(slider.max) - Number(slider.min)) / Number(slider.step) + 1 }, (_, i) => Number(slider.min) + i * Number(slider.step));
  return values.map((value) => {
    fireEvent.change(slider, { target: { value: String(value) } });
    return { value, words: said()!, ...drawn() };
  });
}
/** What the picture itself shows: rings around what was missed, lines to what was found. */
function drawn(picture = document.querySelector("svg")!) {
  const lines = picture.querySelector('path[stroke="rgb(var(--fg))"]')?.getAttribute("d") ?? "";
  return { missed: picture.querySelectorAll("circle[stroke-dasharray]").length, found: lines.match(/M/g)?.length ?? 0 };
}

describe("a drawing in which something can be changed", () => {
  it("Clusters: finds more with every cell, until a search takes more comparisons than an exact scan", () => {
    open("ivf");
    expect(said()).toContain("2 of the 3");
    expect(atEach(SETTINGS.nprobe.label)).toEqual([
      { value: 1, found: 1, missed: 2, words: "Finds 1 of the 3 nearest with 10 comparisons: 5 with centers, 5 with vectors." },
      { value: 2, found: 2, missed: 1, words: "Finds 2 of the 3 nearest with 15 comparisons: 5 with centers, 10 with vectors." },
      { value: 3, found: 3, missed: 0, words: "Finds all 3 nearest with 20 comparisons: 5 with centers, 15 with vectors." },
      { value: 4, found: 3, missed: 0, words: "Finds all 3 nearest with 25 comparisons: 5 with centers, 20 with vectors." },
      { value: 5, found: 3, missed: 0, words: "Finds all 3 nearest with 30 comparisons: 5 with centers, 25 with vectors." },
    ]);
  });

  it("Trees: another tree is cut in other places and finds what those before it missed. A vector in two leaves is compared once", () => {
    open("trees");
    expect(atEach(SETTINGS.n_trees.label)).toEqual([
      { value: 1, found: 1, missed: 2, words: "Finds 1 of the 3 nearest with 7 comparisons: 3 with planes, 4 with vectors." },
      { value: 2, found: 2, missed: 1, words: "Finds 2 of the 3 nearest with 14 comparisons: 7 with planes, 7 with vectors." },
      { value: 3, found: 3, missed: 0, words: "Finds all 3 nearest with 20 comparisons: 11 with planes, 9 with vectors." },
    ]);
  });

  it("Two-part clusters: twice the centers make four times the cells, and as many of those hold less", () => {
    open("imi");
    expect(atEach(SETTINGS.imi_bits.label)).toEqual([
      { value: 1, found: 3, missed: 0, words: "4 centers make 4 cells, and 2 of them are searched. Finds all 3 nearest with 18 comparisons: 4 with centers, 14 with vectors." },
      { value: 2, found: 2, missed: 1, words: "8 centers make 16 cells, and 2 of them are searched. Finds 2 of the 3 nearest with 12 comparisons: 8 with centers, 4 with vectors." },
      { value: 3, found: 2, missed: 1, words: "16 centers make 64 cells, and 2 of them are searched. Finds 2 of the 3 nearest with 18 comparisons: 16 with centers, 2 with vectors." },
    ]);
  });

  it("Rounded: has the lab's choices, and says what each takes and how far off it can be", () => {
    open("sq");
    const { min, max } = recipeFor("sq").params.find(({ key }) => key === "sq_bits")!;
    const all = atEach(SETTINGS.sq_bits.label);
    expect([all[0].value, all[all.length - 1].value]).toEqual([min, max]);
    expect(all.map(({ words }) => words)).toEqual([
      "Only the number of the step is kept, one of 16. These 8 numbers take 4 bytes instead of 32, and each is off by 3.1% of its range at most.",
      "Only the number of the step is kept, one of 64. These 8 numbers take 6 bytes instead of 32, and each is off by 0.8% of its range at most.",
      "Only the number of the step is kept, one of 256. These 8 numbers take 8 bytes instead of 32, and each is off by 0.2% of its range at most.",
    ]);
  });

  it("Rounded: keeps the step a number lies in, whose middle is half a step away at most", () => {
    const range = { smallest: -0.11, largest: 0.13 };
    const size = (range.largest - range.smallest) / 16;
    for (const number of [-0.11, -0.1099, 0, 0.042, 0.1299, 0.13]) {
      const step = stepOf({ number, ...range }, 16);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(16);
      expect(Math.abs(range.smallest + (step + 0.5) * size - number)).toBeLessThanOrEqual(size / 2 + 1e-12);
    }
  });

  it("Rotated + compressed: before the turn no number of a part stands out, and after it one or two hold most of the differences", () => {
    const shares = (part: readonly number[]) => [...part].sort((a, b) => b - a).map((share) => share / part.reduce((sum, one) => sum + one, 0));
    for (const part of MEASURED_TURN.asTheyCome) expect(shares(part)[0]).toBeLessThan(0.21);
    for (const part of MEASURED_TURN.turned) expect(shares(part)[0] + shares(part)[1]).toBeGreaterThan(0.65);

    const picture = open("opq").querySelector("svg")!;
    const tallest = () => Math.max(...[...picture.querySelectorAll<SVGElement>("rect[style]")].map((bar) => Number(bar.style.transform.match(/scaleY\((.+)\)/)![1])));
    expect(said()).toContain("no number of a part stands out");
    expect(tallest()).toBeLessThan(0.2);
    fireEvent.click(screen.getByRole("radio", { name: "Turned" }));
    expect(said()).toContain("one or two numbers of each part hold most of the differences");
    expect(said()).toContain(MEASURED.rotatedLoss);
    expect(tallest()).toBe(1);
  });

  it("Signatures: a bit differs just where a plane runs between a vector and the question", () => {
    for (const angle of ANGLES) {
      const between = PLANES.map((plane) => (angle > 0 ? plane < angle : plane > 180 + angle));
      expect(signatureOf(angle, PLANES.length)).toEqual(between.map((is) => !is));
    }
    expect(sharedWith(PLANES.length)).toEqual([8, 7, 6, 5, 3, 1]);
  });

  it("Signatures: says when the bits put the vectors in the right order, which takes enough planes", () => {
    const container = open("lsh");
    const rows = () => ANGLES.map((_, vector) => [...container.querySelectorAll("svg g")][vector].querySelectorAll('rect:not([fill="none"])').length);
    const all = atEach("Planes");
    expect(all.map(({ words }) => words.includes("the order is right"))).toEqual([false, false, false, false, false, false, false, true]);
    expect(all.map(({ words }) => words.includes("the order is not right yet"))).toEqual([true, true, true, true, true, true, true, false]);
    expect(all[2].words).toMatch(/^Vector 1 shares 3 of 3 bits with the question, vector 6 shares 1\./);
    expect(rows()).toEqual(sharedWith(PLANES.length));
  });
});

describe("a drawing with nothing to change", () => {
  const words = (kind: IndexKind) => open(kind).querySelector("p")?.textContent;

  it("says what its search came to, counted as the lab counts", () => {
    expect(words("flat")).toBe("Finds all 3 nearest with 25 comparisons.");
    // Three layers, and on two of them the same vectors come up again. Those are compared once.
    expect(COMPARED.flat().length).toBeGreaterThan(12);
    expect(words("hnsw")).toBe("Finds all 3 nearest with 12 comparisons.");
    expect(words("ivfhnsw")).toBe("Meets 7 of the 11 centers. Finds all 3 nearest with 11 comparisons: 7 with centers, 4 with vectors.");
  });

  it("shows the stations of Your own in their order, with what the lab offers at each, and the check after them", () => {
    const stops = [...open("custom").querySelectorAll("li")].map((stop) => [...stop.querySelectorAll("span:last-child > span")].map((line) => line.textContent));
    expect(stops).toEqual([
      ["Change", "Rotated, Fewer numbers"], ["Sorting", "Clusters, Clusters via a graph, Two-part clusters"],
      ["Short form", "Rounded, Compressed, Signatures"], ["Visit", "Follow a graph"], [CHECK_WORDS.name],
    ]);
  });
});

describe("every drawing", () => {
  const signs = (kind: IndexKind) => [...open(kind).querySelectorAll('[aria-hidden="true"] li')].map((sign) => sign.textContent);

  it("names the signs in it, and speaks of a miss only where there can be one", () => {
    expect(signs("flat")).toEqual(["The question", "Compared", "Found"]);
    expect(signs("ivf")).toEqual(["The question", "Center", "Compared", "Found", "Missed"]);
    expect(signs("trees")).toEqual(["The question", "Plane", "Compared", "Found", "Missed"]);
    expect(signs("hnsw")).toEqual(["The question", "The way it took", "Compared", "Found"]);
  });

  it.each(EVERY_RECIPE.map(({ kind }) => kind))("%s: has pictures only for the eye, and words and controls for everyone", (kind) => {
    const container = open(kind);
    const pictures = [...container.querySelectorAll("svg")];
    expect(pictures.length).toBeGreaterThan(0);
    expect(pictures.filter((picture) => !picture.closest('[aria-hidden="true"]'))).toEqual([]);
    expect(container.querySelectorAll('[aria-hidden="true"] :is(input, button, [role="status"])')).toHaveLength(0);
    // What can be changed says what came of it.
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(container.querySelector("input, button") ? 1 : 0);
    cleanup();
  });
});
