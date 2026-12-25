import { describe, expect, it } from "vitest";
import { textWidth } from "@/components/charts/labels";
import { HEIGHT, drawingOf, fitting, lineInWords, marksOn, namesBeside, nearest, spread, tagAt, wereTried } from "@/components/findings/sweep";
import { POSTS } from "@/content/findings";
import type { Series, Sweep } from "@/lib/findings/types";
import { post as sample } from "../../setup/samplePost";

const line = (name: string, xs: readonly number[], ys: readonly number[], term?: string): Series => ({ name, term, points: xs.map((x, i) => ({ x, y: ys[i] })) });
const sweep = (series: Series[], other: Partial<Sweep> = {}): Sweep => ({ title: "t", x: { label: "Passage size", unit: "chars" }, y: { label: "Found", unit: "share" }, series, ...other });
const round = (values: readonly number[]) => values.map((value) => Math.round(value * 1000) / 1000);
const { one, five, apart } = sample.results.sweeps;

describe("along the bottom", () => {
  it("are the values that were tried, from the first at one end to the last at the other", () => {
    const { across } = drawingOf(sweep([line("a", [0, 50, 200], [0.5, 0.6, 0.7])]));
    expect(across.map(({ value }) => value)).toEqual([0, 50, 200]);
    expect(across.map(({ at }) => at)).toEqual([0, 0.25, 1]);
  });

  it("they lie evenly where they multiply", () => {
    const { across } = drawingOf(sweep([line("a", [200, 400, 800, 1600], [0.5, 0.6, 0.7, 0.6])], { x: { label: "Passage size", unit: "chars", log: true } }));
    expect(round(across.map(({ at }) => at))).toEqual([0, 0.333, 0.667, 1]);
  });

  it("is the value the site starts with, also where nobody tried it", () => {
    const { across, usual } = drawingOf(sweep([line("a", [100, 200], [0.5, 0.6])], { usual: 500 }));
    expect(across.map(({ value }) => value)).toEqual([100, 200, 500]);
    expect(usual).toMatchObject({ value: 500, at: 1, text: "500" });
  });

  it("are round numbers where the values were measured and not chosen", () => {
    expect(wereTried(apart)).toBe(false);
    const { across } = drawingOf(apart);
    expect(across.map(({ text }) => text)).toEqual(["0.05 ms", "0.1 ms", "0.2 ms", "0.5 ms", "1 ms", "2 ms", "5 ms", "10 ms", "20 ms"].filter((text) => across.some((tick) => tick.text === text)));
    expect(across.length).toBeGreaterThan(2);
  });

  it("are the values that were tried also where not every line has all of them", () => {
    const some = sweep([line("a", [8, 16, 32, 64], [0.1, 0.2, 0.3, 0.4]), line("b", [16, 32, 64, 128], [0.1, 0.2, 0.3, 0.4]), line("c", [192, 384], [0.8, 0.9])], { x: { label: "Bytes", unit: "bytes", log: true } });
    expect(wereTried(some)).toBe(true);
    expect(drawingOf(some).across.map(({ value }) => value)).toEqual([8, 16, 32, 64, 128, 192, 384]);
  });

  it("holds a single value in the middle", () => {
    expect(drawingOf(sweep([line("a", [500], [0.5])])).lines[0].points[0].x).toBe(0.5);
  });
});

describe("up the side", () => {
  const values = (ys: number[], unit: Sweep["y"]["unit"], log?: boolean) => drawingOf(sweep([line("a", ys.map((_, i) => i), ys)], { y: { label: "y", unit, log } })).up.map(({ value }) => value);

  it("an amount starts at nothing, so that twice as much is twice as high", () => {
    expect(values([90, 100], "ms")[0]).toBe(0);
    expect(values([900, 1000], "count")[0]).toBe(0);
  });

  it("a share starts under the lowest, with so much in sight that a small difference looks small", () => {
    const [first, ...rest] = values([0.861, 0.873], "share");
    expect(first).toBeGreaterThan(0);
    expect(rest.at(-1)! - first).toBeGreaterThanOrEqual(0.25);
    expect(rest.at(-1)).toBeLessThanOrEqual(1);
    expect(values([0.1, 0.9], "share")[0]).toBe(0);
  });

  it("is the same in charts that measure the same along the same setting, and in no others", () => {
    const [high, low] = [sweep([line("a", [1, 2], [0.64, 0.85])]), sweep([line("a", [1, 2], [0.38, 0.47])])];
    const other = sweep([line("a", [1, 2], [0.01, 0.02])], { x: { label: "Passages sent", unit: "count" } });
    const scale = (some: Sweep, among: Sweep[] = []) => drawingOf(some, among).up.map(({ text }) => text);
    expect(scale(high, [high, low, other])).toEqual(scale(low, [high, low, other]));
    expect(scale(high)).not.toEqual(scale(low));
    expect(scale(other, [high, low, other])).toEqual(scale(other));
  });

  it("has nothing in it where some lie below", () => {
    expect(values([-5.2, 3.1], "plain")).toContain(0);
    expect(values([-5.2, -3.1], "plain")).toContain(0);
  });

  it("counts bytes in kilobytes of 1,024", () => {
    expect(drawingOf(sweep([line("a", [1, 2], [2048, 9216])], { y: { label: "y", unit: "bytes" } })).up.map(({ text }) => text)).toEqual(["0 B", "2.0 KB", "4.0 KB", "6.0 KB", "8.0 KB", "10 KB"]);
  });

  it("puts the highest at the top and the lowest at the bottom", () => {
    const { up, lines } = drawingOf(sweep([line("a", [1, 2], [0, 1])]));
    expect([up[0].at, up.at(-1)!.at]).toEqual([HEIGHT, 0]);
    expect(lines[0].points.map(({ y }) => y)).toEqual([HEIGHT, 0]);
  });
});

describe("the numbers along the bottom that are written", () => {
  const ticks = [0, 0.1, 0.2, 0.5, 1].map((at, i) => ({ value: i, at, text: "1,000" }));

  it("are all of them where there is room", () => {
    expect(fitting(ticks, 900, null)).toEqual([0, 1, 2, 3, 4]);
  });

  it("are the one that is marked and the two ends first, and never two that touch", () => {
    expect(fitting(ticks, 300, null)).toEqual([0, 2, 3, 4]);
    expect(fitting(ticks, 300, 1)).toEqual([1, 3, 4]);
    expect(fitting(ticks, 40, null)).toEqual([0]);
  });
});

describe("the names at the ends of the lines", () => {
  it("stay where their lines end if there is room", () => {
    expect(spread([{ at: 50, height: 20 }, { at: 200, height: 20 }], 0, 300)).toEqual([40, 190]);
  });

  it("move apart as little as they must, and stay in the chart", () => {
    expect(spread([{ at: 100, height: 20 }, { at: 100, height: 20 }], 0, 300)).toEqual([80, 100]);
    expect(spread([{ at: 0, height: 20 }, { at: 4, height: 20 }, { at: 300, height: 40 }], 0, 300)).toEqual([0, 20, 260]);
    // Whatever order they come in.
    expect(spread([{ at: 110, height: 20 }, { at: 100, height: 20 }, { at: 104, height: 20 }], 0, 300).map(Math.round)).toEqual([115, 75, 95]);
  });

  it("stand beside the plot where each is level with its line", () => {
    const tops = namesBeside(drawingOf(sweep([line("a", [1, 2], [0.1, 0.2]), line("b", [1, 2], [0.8, 0.9])])).lines);
    expect(tops).toHaveLength(2);
    expect(tops![0]).toBeGreaterThan(tops![1]);
  });

  it("stand over the chart, all of them, where one would have to move away from its line or a line ends within the plot", () => {
    expect(namesBeside(drawingOf(five).lines)).toBeNull();
    expect(namesBeside(drawingOf(apart).lines)).toBeNull();
    expect(namesBeside(drawingOf(sweep([line("a", [1, 2], [0.1, 0.9]), line("b", [1, 2], [0.2, 0.9])])).lines)).toBeNull();
    // Beyond the end of its line may be the value the site starts with, and no name may cross that.
    expect(namesBeside(drawingOf(sweep([line("a", [1, 2], [0.1, 0.9])], { usual: 3 })).lines)).toBeNull();
  });
});

describe("the marks on the lines", () => {
  /** Where the marks of each line stand, how large they are, and how far apart the two nearest of different lines are for that size: 10 where they touch. */
  const marks = (some: Sweep, width: number, among: readonly Sweep[] = []) => {
    const { lines } = drawingOf(some, among);
    const { size, aside } = marksOn(lines, width);
    const placed = lines.map(({ points }, line) => points.map(({ id, x, y }) => ({ line, x: x * width + aside.get(id)!, y, moved: aside.get(id)! })));
    const all = placed.flat();
    const nearest = Math.min(Infinity, ...all.flatMap((a) => all.filter((b) => b.line > a.line).map((b) => Math.hypot(a.x - b.x, a.y - b.y)))) / size;
    return { size, placed, nearest };
  };
  const xs = Array.from({ length: 20 }, (_, i) => i + 1);

  it("stand on their points, in full size, where there is room", () => {
    const { size, placed: [points] } = marks(one, 700);
    expect(size).toBe(1);
    expect(points).toHaveLength(one.series[0].points.length);
    expect(points.every(({ moved }) => moved === 0)).toBe(true);
  });

  it("stand side by side where points meet, in the order of the lines, and in the plot", () => {
    const { size, placed } = marks(sweep([line("a", [0, 1, 2], [0.5, 0.6, 0.7]), line("b", [0, 1, 2], [0.5, 0.6, 0.7]), line("c", [0, 1, 2], [0.5, 0.6, 0.9])]), 300);
    expect(size).toBe(1);
    expect(placed.map((points) => round(points.map(({ x }) => x)))).toEqual([[0, 140, 290], [10, 150, 300], [20, 160, 300]]);
  });

  it("are smaller where a chart is crowded, and none is left out or hidden", () => {
    const ys = xs.map(() => 0.84);
    const { size, placed, nearest } = marks(sweep([line("a", xs, ys), line("b", xs, ys), line("c", xs, ys)]), 290);
    expect(size).toBeLessThan(0.7);
    expect(placed.map((points) => points.length)).toEqual([20, 20, 20]);
    expect(nearest).toBeGreaterThan(9.9);
  });

  it("stay on their points where there is room for none of the sizes", () => {
    const { placed } = marks(sweep([line("a", Array.from({ length: 200 }, (_, i) => i), Array.from({ length: 200 }, () => 0.5))]), 280);
    expect(placed[0]).toHaveLength(200);
    expect(placed[0].every(({ moved }) => moved === 0)).toBe(true);
  });

  it("are all there in every chart that a post shows, and hide no other line's, on a phone and on a wide screen", () => {
    for (const { slug, sections, results: { sweeps } } of POSTS) {
      const shown = sections.flatMap(({ blocks }) => blocks.flatMap((block) => (block.type === "sweep" ? [block.of] : [])));
      for (const of of shown) {
        for (const width of [280, 600]) {
          const { placed, nearest } = marks(sweeps[of], width, shown.map((other) => sweeps[other]));
          expect(placed.flat()).toHaveLength(sweeps[of].series.flatMap(({ points }) => points).length);
          // Of twenty numbers of passages, by a length that multiplies, the last have no room beside each other: they stay on their points.
          if (of === "papers_by_characters") expect(placed.flat().every(({ moved }) => moved === 0)).toBe(true);
          else expect(nearest, `${slug}, ${of}, ${width}`).toBeGreaterThan(9.9);
        }
      }
    }
  });
});

describe("the tag with the value of a point", () => {
  /** Where it stands, seen from the point in the middle of three or from the last one. */
  const side = (some: Sweep, name: string, p: 1 | 2): string => {
    const { lines } = drawingOf(some);
    const point = lines.find((one) => one.name === name)!.points[p];
    const { x, y } = tagAt(point, lines.flatMap(({ points }) => points), 400);
    const [right, down] = [x - point.x * 400, y - point.y];
    return down < -20 ? "above" : down > 20 ? "below" : right > 20 ? "right" : right < -20 ? "left" : "on it";
  };
  const level = (name: string, y: number) => line(name, [0, 1, 2], [y, y, y]);

  it("is above the point where there is room", () => {
    expect(side(sweep([level("a", 0.5), level("b", 0.7)]), "a", 1)).toBe("above");
    expect(side(sweep([level("a", 0), level("b", 1)]), "b", 1)).toBe("below");
  });

  it("stands where it hides no point of another line", () => {
    // The fourth is far above them, so that the third has room over it.
    const close = sweep([level("a", 0.47), level("b", 0.5), level("c", 0.53), level("d", 0.7)]);
    expect(side(close, "a", 1)).toBe("below");
    expect(side(close, "b", 1)).toBe("right");
    expect(side(close, "b", 2)).toBe("left");
    expect(side(close, "c", 1)).toBe("above");
  });

  it("never reaches so far that a phone's page could be moved sideways", () => {
    const { lines: [{ points }] } = drawingOf(sweep([line("a", [0, 1, 2], [6900, 7000, 6950])], { y: { label: "Time", unit: "s" } }));
    for (const point of points) {
      const [{ x }, half] = [tagAt(point, points, 240), textWidth(point.value, 14) / 2 + 8];
      expect(half).toBeGreaterThan(36);
      expect(x - half).toBeGreaterThan(-24.5);
      expect(x + half).toBeLessThan(240 + 16.5);
    }
  });
});

describe("in words", () => {
  it("a point says whose it is, where it is and what it is", () => {
    const { lines } = drawingOf(five);
    expect(lines[0].points[3].words).toBe("Passages fetched: 5. Word search (BM25): 75.2%");
    expect(drawingOf(one).lines[0].points[2].words).toBe("Passage size: 400 characters. Merged (RRF): 84.2%");
  });

  it("a name that is itself a size cannot be taken for the place of the point", () => {
    const { first } = drawingOf(sweep([line("1,500 characters", [500], [0.398])], { usual: 500 }));
    expect(first.words).toBe("Passage size: 500 characters (by default). 1,500 characters: 39.8%");
  });

  it("the point the site starts with says so", () => {
    expect(drawingOf(one).lines[0].points[3].words).toBe("Passage size: 500 characters (by default). Merged (RRF): 86.4%");
  });

  it("a line says where it starts and ends, and where it is highest and lowest between", () => {
    expect(lineInWords(one, one.series[0])).toBe("Merged (RRF), by passage size: 61.2% at 100 characters, 70.3% at 3,200 characters. Highest at 500 characters: 86.4%.");
    expect(lineInWords(sweep([]), line("a", [1, 2, 3], [0.5, 0.2, 0.4]))).toBe("a, by passage size: 50% at 1 character, 40% at 3 characters. Lowest at 2 characters: 20%.");
    expect(lineInWords(five, five.series[0])).toBe("Word search (BM25), by passages fetched: 51% at 1, 90.1% at 20.");
    expect(lineInWords(apart, apart.series[0])).toBe("Exact scan (Flat), by time per question: 100% at 12 ms.");
    expect(lineInWords(sweep([], { x: { label: "RRF constant", unit: "count" } }), line("a", [16], [0.5]))).toBe("a, by RRF constant: 50% at 16.");
  });

  it("starts on the line the site starts with, where the lines are values of another setting", () => {
    const [a, b] = [line("Passages of 200", [1, 3], [0.1, 0.2]), { ...line("Passages of 500", [1, 3], [0.3, 0.4]), usual: true }];
    expect(drawingOf(sweep([a, b], { usual: 3 })).first.words).toBe("Passage size: 3 characters (by default). Passages of 500: 40%");
    expect(drawingOf(sweep([a, b])).first.words).toBe("Passage size: 3 characters. Passages of 500: 40%");
  });

  it("starts with the value the site starts with, on the first line that has it", () => {
    expect(drawingOf(one).first.words).toContain("by default");
    expect(drawingOf(apart).first.words).toContain("Exact scan");
    expect(drawingOf(sweep([line("a", [1, 2], [0.1, 0.2]), line("b", [3, 4], [0.3, 0.4])], { usual: 3 })).first.words).toBe("Passage size: 3 characters (by default). b: 30%");
  });
});

it("finds the point that is nearest to the pointer", () => {
  const { lines } = drawingOf(sweep([line("a", [0, 1], [0, 0]), line("b", [0, 1], [1, 1])]));
  const points = lines.flatMap(({ points }) => points);
  expect(nearest(points, 390, 280, 400).words).toBe("Passage size: 1 character. a: 0%");
  expect(nearest(points, 10, 20, 400).words).toBe("Passage size: 0 characters. b: 100%");
});
