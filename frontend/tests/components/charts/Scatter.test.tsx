import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Scatter } from "@/components/charts/Scatter";
import { crosses, distance, meet, placeNames, shared, textWidth, type Line } from "@/components/charts/labels";
import { EDGE, plotOf } from "@/components/charts/plot";
import { aboutTheSame, bestTrade, bestTrades, clearlyFaster, closest, describeMeasured, exactOf, placesByTime, sameAsAbove, type Measured } from "@/components/charts/trade";
import type { IndexKind } from "@/lib/lab/types";
import { rng } from "@/lib/lab/vectors";

const index = (kind: IndexKind, recall: number, ms: number, name: string = kind): Measured => ({ id: name, kind, name, recall, ms });
const exact = index("flat", 1, 0.4, "Exact scan");
const FIVE = [exact, index("ivf", 0.976, 0.09, "Clusters"), index("hnsw", 0.994, 0.062, "Graph"), index("pq", 0.81, 0.11, "Compressed"), index("ivfpq", 0.74, 0.048, "Clusters + compressed")];
const TWELVE = [
  index("flat", 1, 18.4, "Exact scan"),
  ...[4, 16, 48].map((n, i) => index("ivf", [0.62, 0.91, 0.987][i], [0.31, 1.12, 3.24][i], `Clusters, ${n} of 245 searched`)),
  ...[8, 16, 32].map((n, i) => index("hnsw", [0.89, 0.968, 0.992][i], [0.12, 0.21, 0.38][i], `Graph, ${n} links`)),
  ...[48, 96].map((n, i) => index("pq", [0.78, 0.9][i], [2.6, 4.9][i], `Compressed, ${n} codes`)),
  ...[4, 16, 48].map((n, i) => index("ivfpq", [0.55, 0.74, 0.8][i], [0.09, 0.24, 0.71][i], `Clusters + compressed, ${n}`)),
];
/** The same twelve with times near enough for an even scale, where most of them stand close together. */
const CROWDED = TWELVE.map((one) => ({ ...one, ms: 2 + one.ms }));
const SAME = (["flat", "ivf", "hnsw", "pq", "ivfpq"] as const).map((kind) => index(kind, 1, 0.2, `Index ${kind}`));
/** One of every kind, under names as the Indexes room gives them. */
const FOURTEEN = [
  index("flat", 1, 1.4, "Exact scan"), index("ivf", 0.95, 0.35, "Clusters, 55 cells"), index("trees", 0.93, 0.52, "Trees, 12 trees"),
  index("imi", 0.94, 0.21, "Two-part clusters, 6 bits per half"), index("ivfhnsw", 0.96, 0.24, "Clusters via a graph, 219 cells"),
  index("hnsw", 0.99, 0.19, "Graph, 16 links"), index("sq", 0.995, 0.9, "Rounded, 8 bits"), index("pq", 0.71, 0.31, "Compressed, 48 parts"),
  index("opq", 0.79, 0.33, "Rotated + compressed, 48 parts"), index("lsh", 0.62, 0.12, "Signatures, 384 bits"),
  index("ivfpq", 0.69, 0.14, "Clusters + compressed, 55 cells"), index("hnswpq", 0.72, 0.16, "Graph + compressed, 16 links"),
  index("opqivfpq", 0.77, 0.15, "Rotated + clusters + compressed, 55 cells"), index("custom", 0.9, 0.18, "Fewer numbers + two-part clusters + rounded"),
];
const long = (cells: number) => `Rotated + clusters + compressed, ${cells} cells`;
/** Three in the colour of clusters, and three of one kind that only the end of a long name tells apart. */
const ALIKE = [
  exact, index("ivf", 0.95, 0.12, "Clusters, 55 cells"), index("imi", 0.94, 0.08, "Two-part clusters, 6 bits per half"), index("ivfhnsw", 0.96, 0.1, "Clusters via a graph, 219 cells"),
  ...[64, 128, 256].map((cells, i) => index("opqivfpq", 0.74 + i / 50, 0.05 + i / 50, long(cells))),
];

describe("two times", () => {
  it("are about the same within a tenth of a millisecond, whatever they are, and a longer one where they read the same", () => {
    // One index, measured three times.
    expect([aboutTheSame(0.071, 0.031), aboutTheSame(0.031, 0.062), aboutTheSame(0.062, 0.071)]).toEqual([true, true, true]);
    expect([aboutTheSame(0.4, 0.3), aboutTheSame(0.3, 0.4), aboutTheSame(0.4, 0.31)]).toEqual([false, false, true]);
    expect([aboutTheSame(20.3, 20.1), aboutTheSame(20.4, 19.49), aboutTheSame(20.4, 18)]).toEqual([true, true, false]);
    expect([aboutTheSame(0, 0), aboutTheSame(0, 5)]).toEqual([true, false]);
  });

  it("that are about the same share a place, and all that are about as fast as the exact scan share its place", () => {
    const places = (scan: number | null, ...times: number[]) => {
      const rows = [...(scan === null ? [] : [index("flat", 1, scan)]), ...times.map((ms, i) => index("ivf", 1, ms, `${i}`))];
      const all = placesByTime(rows, ({ ms }) => ms, exactOf(rows));
      return rows.map((row) => all.get(row));
    };
    expect(places(0.05, 0.071, 0.031, 0.062)).toEqual([0, 0, 0, 0]);
    expect(places(0.4, 0.062, 0.09, 0.11, 0.35, 0.48, 0.7)).toEqual([1, 0, 0, 0, 1, 1, 2]);
    // 0.31 is about as fast as the scan and 0.29 is not, so it does not matter how near those two are to each other.
    expect(places(0.4, 0.29, 0.31)).toEqual([1, 0, 1]);
    expect(places(null, 0.05, 0.1, 0.3)).toEqual([0, 0, 1]);
    // The third is not about the same as the first, but nobody can tell it from the second: the table says so.
    const rows = [0.65, 0.74, 0.77, 0.9].map((ms) => index("ivf", 1, ms));
    const all = placesByTime(rows, ({ ms }) => ms, undefined);
    expect(rows.map((row) => all.get(row))).toEqual([0, 0, 1, 2]);
    expect(rows.map((_, i) => sameAsAbove(rows, i, all, ({ ms }) => ms))).toEqual([false, true, true, false]);
    const none: { ms?: number }[] = [{ ms: 2 }, {}];
    expect(placesByTime(none, ({ ms }) => ms, undefined).get(none[1])).toBeUndefined();
  });
});

describe("the best trade", () => {
  it("is the fastest that finds enough", () => {
    expect(bestTrade(FIVE)?.name).toBe("Graph");
    expect(bestTrade(TWELVE)?.name).toBe("Graph, 16 links");
  });

  it("counts a recall of just 95%, also where the average is a hair under it", () => {
    expect(bestTrade([exact, index("ivf", 0.95, 0.1)])?.kind).toBe("ivf");
    expect(bestTrade([exact, index("ivf", 0.95 - Number.EPSILON, 0.1)])?.kind).toBe("ivf");
    expect(bestTrade([exact, index("ivf", 0.949, 0.1)])).toBe(exact);
  });

  it("goes to the one that finds the most among the fastest, which are not ranked by times that are about the same", () => {
    expect(bestTrade([index("ivf", 0.96, 0.1001), index("hnsw", 0.99, 0.1004)])?.kind).toBe("hnsw");
    const near = [exact, index("ivf", 0.96, 0.05), index("hnsw", 0.99, 0.09), index("sq", 0.97, 0.14), index("imi", 1, 0.2), index("lsh", 0.5, 0.05)];
    expect(bestTrades(near).map(({ kind }) => kind)).toEqual(["hnsw", "sq", "ivf"]);
  });

  it("can be the exact scan", () => {
    expect(bestTrade([exact, index("ivf", 0.97, 0.6), index("pq", 0.8, 0.1)])).toBe(exact);
  });

  it("is the exact scan too where nothing is faster by more than a tenth of a millisecond, as in a small library", () => {
    const scan = index("flat", 1, 0.06);
    expect(bestTrade([scan, index("imi", 1, 0.022), index("hnsw", 1, 0.03)])).toBe(scan);
    expect(bestTrade([exact, index("ivf", 0.97, 0.31)])).toBe(exact);
    expect(bestTrade([exact, index("ivf", 0.97, 0.29)])?.kind).toBe("ivf");
    // Longer than that, but both times print as 20 ms.
    const slow = index("flat", 1, 20.3);
    expect(bestTrade([slow, index("ivf", 1, 20.1)])).toBe(slow);
  });

  it("is none of them when none finds enough, and then the closest is the one that finds the most", () => {
    const poor = [index("pq", 0.52, 0.1), index("ivfpq", 0.71, 0.4), index("ivf", 0.71, 0.3)];
    expect(bestTrade(poor)).toBeNull();
    expect(closest(poor).kind).toBe("ivf");
  });

  it("needs something to choose between, and leaves the list as it was", () => {
    expect(bestTrade([])).toBeNull();
    expect(bestTrade([exact])).toBeNull();
    const list = [...FIVE];
    bestTrade(list);
    expect(list).toEqual(FIVE);
  });
});

describe("the sentences", () => {
  it("compare an index with the exact scan", () => {
    expect(describeMeasured(FIVE[1], exact)).toBe("Clusters: finds 97.6% of the true nearest in 0.09 ms a question, 4.4 times as fast as the exact scan.");
    expect(describeMeasured(index("pq", 0.9, 0.8, "Compressed"), exact)).toBe("Compressed: finds 90% of the true nearest in 0.8 ms a question, 2 times as long as the exact scan.");
    expect(describeMeasured(index("ivf", 0.9, 0.41, "Clusters"), exact)).toBe("Clusters: finds 90% of the true nearest in 0.41 ms a question, about as fast as the exact scan.");
    expect(describeMeasured(exact, exact)).toBe("Exact scan: finds 100% of the true nearest in 0.4 ms a question. The others are measured against it.");
  });

  it("say about as fast wherever less than a tenth of a millisecond lies between the two", () => {
    const scan = index("flat", 1, 0.06, "Exact scan");
    expect(describeMeasured(index("imi", 1, 0.022, "Two-part clusters"), scan)).toBe("Two-part clusters: finds 100% of the true nearest in 0.022 ms a question, about as fast as the exact scan.");
    expect(describeMeasured(index("opq", 1, 0.15, "Rotated"), scan)).toContain(", about as fast as the exact scan.");
    // No sentence says "about as fast" of an index that is marked as clearly faster, or the other way round.
    for (const ms of [0.05, 0.29, 0.3, 0.31, 18, 19.2, 19.4, 19.6, 20.1]) for (const other of [0.4, 20.4]) {
      if (ms < other) expect(describeMeasured(index("ivf", 1, ms), { ...scan, ms: other }).includes("about as fast"), `${ms} and ${other}`).toBe(!clearlyFaster({ ms }, { ms: other }));
    }
  });

  it("make no comparison without an exact scan or without a time", () => {
    expect(describeMeasured(FIVE[1], undefined)).toBe("Clusters: finds 97.6% of the true nearest in 0.09 ms a question.");
    expect(describeMeasured(index("ivf", 1, 0, "Clusters"), exact)).toBe("Clusters: finds 100% of the true nearest in 0 ms a question.");
  });
});

describe("the plot", () => {
  const at = (indexes: readonly Measured[], width = 720) => plotOf(indexes, width, 400);

  it("goes up with recall and to the right with time", () => {
    const { points } = at(FIVE);
    expect(points.map((point) => point.index.name)).toEqual(["Clusters + compressed", "Graph", "Clusters", "Compressed", "Exact scan"]);
    const x = points.map((point) => point.x);
    expect(x).toEqual([...x].sort((a, b) => a - b));
    const byRecall = [...points].sort((a, b) => a.index.recall - b.index.recall).map((point) => point.y);
    expect(byRecall).toEqual([...byRecall].sort((a, b) => b - a));
  });

  it("multiplies along the axis only when the times are far apart, and never from nothing", () => {
    expect(at(FIVE).log).toBe(false);
    expect(at(TWELVE).log).toBe(true);
    expect(at([exact, index("ivf", 1, 0)]).log).toBe(false);
  });

  it("starts a linear axis at zero", () => {
    expect(at(FIVE).times[0]).toEqual({ value: 0, at: EDGE.left });
  });

  it("always names the best trade and the exact scan", () => {
    for (const [indexes, named] of [[FIVE, ["Graph", "Exact scan"]], [FOURTEEN, ["Graph, 16 links", "Exact scan"]], [[exact, index("ivf", 1, 0.38)], ["Exact scan"]]] as const) {
      const { points } = at(indexes);
      // Any other that has one stands at the head of a stack.
      expect(points.filter(({ index: one, name }) => name && (!name.stack.length || (named as readonly string[]).includes(one.name))).map((point) => point.index.name).sort()).toEqual([...named].sort());
    }
  });

  it("gives the others a short name where it fits right beside its mark, clear of everything else", () => {
    expect(at(FIVE).points.filter(({ note }) => note).map(({ note }) => note!.text).sort()).toEqual(["Clusters", "Clusters + compressed", "Compressed"]);
    // Two of one kind keep their whole names, by which alone they can be told apart.
    expect(at([exact, index("hnsw", 0.97, 0.1, "Graph, 8 links"), index("hnsw", 0.9, 0.2, "Graph, 32 links")]).points.flatMap(({ note }) => (note ? [note.text] : []))).toEqual(["Graph, 32 links"]);
    for (const indexes of [FIVE, SAME, TWELVE, CROWDED, ALIKE, FOURTEEN]) for (let width = 312; width <= 1200; width += 24) {
      const { points, corner } = at(indexes, width);
      for (const [i, { note }] of points.entries()) {
        if (!note) continue;
        const who = `at ${width}, ${note.text}`;
        for (const [j, other] of points.entries()) {
          if (j !== i) expect(distance(other, note), `${who} covers ${other.index.name}`).toBeGreaterThan(10);
          if (j !== i && other.note) expect(shared(other.note, note), who).toBe(0);
          if (other.name) expect(shared(other.name, note), who).toBe(0);
        }
        if (corner?.at) expect(shared(corner.at, note), who).toBe(0);
        expect(note.x, who).toBeGreaterThanOrEqual(EDGE.left);
        expect(note.x + note.width, who).toBeLessThanOrEqual(width);
      }
    }
  });

  it("says how many times as fast the best trade is, unless that is the scan itself or its line would run through others", () => {
    expect([at(FIVE).lead, at(SAME).lead, at(FIVE.slice(1)).lead]).toEqual(["6.5×", null, null]);
    expect([at(TWELVE).lead, at(TWELVE, 312).lead]).toEqual(["88×", null]);
  });

  // From a phone to the widest there is.
  it.each<[string, readonly Measured[]]>([
    ["five", FIVE], ["five equal", SAME], ["twelve", TWELVE], ["twelve crowded", CROWDED], ["seven alike", ALIKE], ["fourteen", FOURTEEN],
  ])("gives %s indexes names that cover nothing, and lines that cross nothing (%#)", (_, indexes) => {
    for (let width = 312; width <= 768; width += 12) {
      const { points, corner } = at(indexes, width);
      const all = points.map((point) => point.name);
      all.forEach((name, i) => {
        if (!name) return;
        const who = `at ${width}, ${points[i].index.name}`;
        const others = all.flatMap((one, other) => (other !== i && one ? [one] : []));
        // A stack is the name of several marks that lie on one another.
        const owners = points.filter((point, other) => other === i || name.stack.some(({ index }) => index === point.index));
        const marks = points.filter((_, other) => other !== i).map(({ x, y }) => ({ x: x - 8, y: y - 8, width: 16, height: 16 }));
        for (const box of [...others, ...marks, ...(corner?.at ? [corner.at] : [])]) {
          expect(shared(name, box), `${who} covers something`).toBe(0);
          expect(name.tie && crosses(name.tie, box), `${who} has a line that runs through something`).toBeFalsy();
        }
        expect(others.some((other) => name.tie && other.tie && meet(name.tie, other.tie)), `${who} has a line that crosses another`).toBe(false);
        // Without a line, a name belongs to the mark it is nearest to.
        const own = Math.min(...owners.map((point) => distance(point, name)));
        if (!name.tie) for (const point of points) if (!owners.includes(point)) expect(distance(point, name), `${who} seems to be the name of ${point.index.name}`).toBeGreaterThan(own);
        expect(name.x).toBeGreaterThanOrEqual(0);
        expect(name.y).toBeGreaterThanOrEqual(0);
        expect(name.x + name.width).toBeLessThanOrEqual(width);
        expect(name.y + name.height).toBeLessThanOrEqual(400);
      });
    }
  });

  it("names every one of the marks that lie on one another, in one stack beside the place", () => {
    // As a benchmark in a small library has them: three in one place, and one apart.
    const heap = [index("flat", 1, 0.055, "Exact scan"), index("ivf", 1, 0.055, "Clusters, 5 cells"), index("pq", 1, 0.0545, "Compressed, 48 parts"), index("hnsw", 1, 0.03, "Graph, 10 links")];
    for (const width of [326, 592, 720]) {
      const { points } = at(heap, width);
      const [scan, ...rest] = [points.find(({ index: { kind } }) => kind === "flat")!, ...points.filter(({ name }) => name && !name.stack.length)];
      expect(scan.name!.stack.map(({ text }) => text).sort(), `at ${width}`).toEqual(["Clusters", "Compressed"]);
      expect(rest).toEqual([]);
      expect(points.find(({ index: { kind } }) => kind === "hnsw")!.note?.text).toBe("Graph");
      // One name, one line that says it is the best trade, and one line for each of the others.
      expect(scan.name!.height).toBe(4 * 17);
    }
    // Marks that stand close have a stack too where one of them would else have no name: here Clusters, between the scan and Graph.
    const close = [[0.0125, 0.0137, 0.0161, 0.03], [0.043, 0.035, 0.028, 0.054], [0.044, 0.042, 0.029, 0.054]];
    for (const [scan, clusters, graph, codes] of close) for (const width of [326, 358, 592, 720]) {
      const { points } = at([index("flat", 1, scan, "Exact scan"), index("ivf", 1, clusters, "Clusters, 5 cells"), index("hnsw", 1, graph, "Graph, 9 links"), index("pq", 1, codes, "Compressed, 48 parts")], width);
      const said = points.flatMap(({ name, note }) => [...(name ? [name.text, ...name.stack.map(({ text }) => text)] : []), ...(note ? [note.text] : [])]);
      expect(said.sort(), `at ${width}, ${scan} ms`).toEqual(["Clusters", "Compressed", "Exact scan", "Graph"]);
    }
    // Each name is there once: a mark in a stack has none beside it too.
    for (const indexes of [SAME, TWELVE, CROWDED, FOURTEEN]) for (const width of [326, 720]) {
      const { points } = at(indexes, width);
      const stacked = points.flatMap(({ name }) => name?.stack.map((one) => one.index) ?? []);
      expect(new Set(stacked).size).toBe(stacked.length);
      for (const { index: one, name, note } of points) if (stacked.includes(one)) expect([name, note]).toEqual([null, null]);
    }
  });

  it("leaves no mark without a name: whichever has none in the plot is in the list under it, from left to right", () => {
    for (const indexes of [FIVE, SAME, TWELVE, CROWDED, ALIKE, FOURTEEN]) for (let width = 264; width <= 768; width += 24) {
      const { points, rest } = at(indexes, width);
      const inPlot = points.flatMap(({ index: one, name, note }) => [...(name ? [one, ...name.stack.map((other) => other.index)] : []), ...(note ? [one] : [])]);
      const said = [...inPlot, ...rest.map((one) => one.index)].map(({ name }) => name);
      expect(said.sort(), `at ${width}`).toEqual(indexes.map(({ name }) => name).sort());
      const order = points.map((point) => point.index);
      expect(rest.map((one) => order.indexOf(one.index)), `at ${width}`).toEqual(order.flatMap((one, i) => (rest.some((other) => other.index === one) ? [i] : [])));
    }
    // As wide as a phone of 360 pixels leaves it, and as wide as beside the settings on a desk.
    expect(at(FOURTEEN, 328).rest.length).toBeGreaterThan(5);
    expect([at(FIVE, 328).rest, at(FIVE, 592).rest]).toEqual([[], []]);
    // Two of one kind have one mark, so there it is the whole name.
    expect(at(TWELVE, 328).rest.map(({ text }) => text)).toContain("Compressed, 96 codes");
  });

  it("keeps the name of the best trade well under what stands over the plot, also with another mark right below it", () => {
    // The stress test: the mark under the best one pushes its name up.
    for (const [scan, clusters, codes, times] of [[3.5, 0.75, 0.6, "5.8×"], [4.6, 1.3, 1, "4.6×"]] as const) for (const width of [326, 358, 592, 720]) {
      const { points, lead } = at([index("flat", 1, scan, "Exact scan"), index("ivf", 0.984, clusters, "Clusters"), index("pq", 0.996, codes, "Compressed")], width);
      expect(lead).toBe(times);
      expect(points[0].name!.y, `at ${width}`).toBeGreaterThanOrEqual(12);
    }
  });

  it("puts a long name on two lines, so that its end can be read too: there two of one kind differ", () => {
    // The best one has a line more, which says that it is, and over its name the large number.
    const named = (name: string) => at([exact, index("ivf", 0.97, 0.1, name)]).points[0].name!;
    const { lines, width, height } = named(long(128));
    expect([lines, height]).toEqual([2, 82]);
    expect(width).toBeGreaterThan(Math.max(...["Rotated + clusters +", "compressed, 128 cells"].map((line) => textWidth(line, 13))));
    expect(width).toBeLessThanOrEqual(192);
    expect(named("Clusters, 55 cells")).toMatchObject({ lines: 1, height: 65 });
    // What does not fit on two lines is as wide as a name can be, and so is a single long word.
    for (const name of ["The one with many links that I built on Tuesday after reading about small worlds", "Donaudampfschifffahrtsgesellschaftskapitän"]) {
      expect(named(name)).toMatchObject({ lines: 2, width: 192, height: 82 });
    }
  });

  it("parts marks that would hide each other, and keeps them inside", () => {
    const { points } = at(SAME);
    points.forEach((a, i) => {
      for (const b of points.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(12);
      expect(a.x).toBeLessThanOrEqual(720 - EDGE.right);
    });
  });

  it("keeps the faster of two further left, however near their times are", () => {
    const random = rng(7);
    const near = (ms: number) => Array.from({ length: 3 }, () => ms + 0.006 * random());
    const crowds = [[0.397, 0.4], [0.02, 0.022, 0.4], ...Array.from({ length: 200 }, () => [...near(0.4 * random()), ...near(0.4 * random()), 0.4])];
    for (const recalls of [[1], [1, 0.998, 0.6]]) {
      for (const times of crowds) {
        const { points } = at(times.map((ms, i) => index("ivf", recalls[i % recalls.length], ms, `${ms}`)));
        const x = points.map((point) => point.x);
        expect(x, `${points.map((point) => point.index.ms)}`).toEqual([...x].sort((a, b) => a - b));
        points.forEach((a, i) => { for (const b of points.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(12); });
      }
    }
  });

  it("has in its marked corner just the indexes that could be the best trade, also where marks had to step aside", () => {
    const scan = index("flat", 1, 0.06);
    const small = [scan, index("imi", 1, 0.022), index("hnsw", 1, 0.03)];
    // An index that finds enough and is faster by less than counts, one by just enough, and three on one place at the edge.
    const near = [0.31, 0.3, 0.29].map((ms) => [exact, index("ivf", 0.97, ms)]);
    const heap = [exact, ...[0.299, 0.3, 0.301].map((ms, i) => index("hnsw", 1, ms, `Graph ${i}`))];
    for (const indexes of [FIVE, TWELVE, CROWDED, SAME, FOURTEEN, ALIKE, small, ...near, heap, [exact, index("hnsw", 1, 0.402)]]) {
      for (const width of [326, 720]) {
        const { corner, points } = at(indexes, width);
        const edge = corner ? corner.area.x + corner.area.width : EDGE.left;
        const scanned = indexes.find(({ kind }) => kind === "flat")!;
        for (const point of points) {
          const who = `at ${width}, ${point.index.name}, ${point.index.ms} ms`;
          if (clearlyFaster(point.index, scanned)) expect(point.x, who).toBeLessThanOrEqual(edge);
          else expect(point.x, who).toBeGreaterThanOrEqual(edge);
        }
        const inIt = points.some((point) => point.index.recall >= 0.95 && clearlyFaster(point.index, scanned));
        expect(bestTrade(indexes) !== scanned, `at ${width}, ${indexes.map(({ ms }) => ms)}`).toBe(inIt);
      }
    }
    // In a small library nothing can be faster by a time that counts, so there is no such corner, and no word of one.
    expect(at(small).corner).toBeNull();
  });

  it("shades where an index is about as fast as the exact scan, from the corner on, with just those in it", () => {
    const scan = index("flat", 1, 0.06);
    const small = [scan, index("imi", 1, 0.022), index("hnsw", 1, 0.03)];
    const mixed = [exact, ...[0.05, 0.29, 0.31, 0.45, 0.499, 0.51, 1.2].map((ms, i) => index("ivf", 0.97, ms, `${i}`))];
    for (const indexes of [small, mixed, CROWDED, [exact, index("hnsw", 1, 0.402)], [index("flat", 1, 20.3), index("ivf", 1, 20.1), index("hnsw", 1, 2)]]) {
      for (const width of [326, 720]) {
        const { same, corner, points } = at(indexes, width);
        const scanned = exactOf(indexes)!;
        if (!same) { expect(points.filter(({ index: { ms } }) => aboutTheSame(ms, scanned.ms))).toHaveLength(1); continue; }
        expect(same.x).toBe(corner ? corner.area.x + corner.area.width : EDGE.left);
        expect(same.x + same.width).toBeLessThanOrEqual(width - EDGE.right);
        for (const { x, index: { ms } } of points) {
          if (aboutTheSame(ms, scanned.ms)) { expect(x, `${ms}`).toBeGreaterThanOrEqual(same.x); expect(x, `${ms}`).toBeLessThanOrEqual(same.x + same.width); }
          else expect(x <= same.x || x >= same.x + same.width, `${ms}`).toBe(true);
        }
      }
    }
    expect(at(small).same).toEqual({ x: EDGE.left, width: 720 - EDGE.right - EDGE.left });
    expect([at(FIVE).same, at(FIVE.slice(1)).same]).toEqual([null, null]);
  });

  it("marks where an index is faster than the exact scan and finds enough, and says so where the names leave room", () => {
    const { corner, points } = at(FIVE);
    expect(corner!.area).toMatchObject({ x: EDGE.left, y: EDGE.top });
    expect(corner!.area.x + corner!.area.width).toBeCloseTo(EDGE.left + (points.at(-1)!.x - EDGE.left) * 0.75); // 0.3 ms, a tenth less than the scan
    expect(corner!.words).toEqual(["Clearly faster than the exact scan", "and finds at least 95%"]);
    // Two lines do not fit into this one, but one does. Where the marks and a name fill it, the words are right over it.
    const [low, full] = [at(TWELVE.slice(0, 3)), at(TWELVE.slice(0, 7))];
    expect(low.corner!.words).toEqual(["Clearly faster than the exact scan and finds at least 95%"]);
    expect(low.corner!.at!.y + low.corner!.at!.height).toBeLessThan(low.corner!.area.y + low.corner!.area.height);
    expect(full.corner!.at!.y + full.corner!.at!.height).toBeLessThan(full.corner!.area.y);
    // In the last two a name lies, or ends, where the words would go. Right beside it they would read as a part of it.
    for (const plot of [at(FIVE), low, full, ...[0.27, 0.252].map((ms) => at([exact, index("ivf", 0.955, ms, "Clusters")]))]) {
      const words = plot.corner!.at!;
      for (const { x, y, name } of plot.points) {
        expect(distance({ x, y }, words)).toBeGreaterThanOrEqual(10);
        if (name) expect(shared(name, { ...words, x: words.x - 12, width: words.width + 24 })).toBe(0);
      }
    }
    // An exact scan that is nearly the fastest leaves no room for words at all, and without one there is no such place.
    expect(at([index("flat", 1, 0.15), index("ivf", 0.97, 0.5)]).corner).toMatchObject({ at: null });
    expect(at(FIVE.slice(1)).corner).toBeNull();
  });
});

describe("placing names", () => {
  const room = { x: 0, y: 0, width: 400, height: 300 };
  const mark = (x: number, y: number) => ({ x, y, reach: 10, width: 80, height: 17 });

  it("puts a name to the right of its mark, or to the left where the room ends", () => {
    const [free, edge] = placeNames([mark(100, 100), mark(380, 200)], room);
    expect(free).toMatchObject({ x: 116, y: 91.5, tie: null });
    expect(edge.x + edge.width).toBe(380 - 16);
  });

  it("goes around what is taken, and ties a name to its mark when it had to go far", () => {
    const [name] = placeNames([mark(100, 100)], room, [{ x: 0, y: 60, width: 400, height: 80 }]);
    expect(shared(name, { x: 0, y: 60, width: 400, height: 80 })).toBe(0);
    expect(name.tie).not.toBeNull();
    expect(Math.hypot(name.tie![0].x - 100, name.tie![0].y - 100)).toBeCloseTo(10);
  });

  it("puts a name that could be taken for a neighbour's further away, with a line to its own mark", () => {
    const [left, middle, right] = placeNames([mark(150, 100), mark(174, 100), mark(198, 100)], room);
    expect([left.tie, right.tie]).toEqual([null, null]);
    expect(middle.tie).not.toBeNull();
  });

  it("knows two lines that cross", () => {
    const line = (x: number, y: number, toX: number, toY: number): Line => [{ x, y }, { x: toX, y: toY }];
    expect(meet(line(0, 0, 10, 10), line(0, 10, 10, 0))).toBe(true);
    expect(meet(line(0, 0, 10, 10), line(0, 10, 4, 6))).toBe(false);
    expect(meet(line(0, 0, 10, 0), line(0, 5, 10, 5))).toBe(false);
  });

  it("knows a line that runs through a box from one that passes it", () => {
    const box = { x: 10, y: 10, width: 10, height: 10 };
    expect(crosses([{ x: 0, y: 0 }, { x: 30, y: 30 }], box)).toBe(true);
    expect(crosses([{ x: 0, y: 15 }, { x: 30, y: 15 }], box)).toBe(true);
    expect(crosses([{ x: 0, y: 0 }, { x: 30, y: 8 }], box)).toBe(false);
    expect(crosses([{ x: 0, y: 0 }, { x: 9, y: 9 }], box)).toBe(false);
    expect(crosses([{ x: 5, y: 0 }, { x: 5, y: 30 }], box)).toBe(false);
  });

  it("reckons a text no narrower than it is", () => {
    // Measured in a browser in Hanken Grotesk at weight 600, as a share of the type size.
    for (const [text, width] of [["Graph, 16 links", 6.8], ["Clusters, 4 of 28 searched", 11.8], ["Exact scan", 4.9], ["Compressed, 48 codes", 10.27], ["Clearly faster than the exact scan", 15.3], ["MMMM", 3.41]] as const) {
      expect(textWidth(text, 13)).toBeGreaterThanOrEqual(width * 13);
      expect(textWidth(text, 13)).toBeLessThan(width * 13 * 1.15);
    }
  });
});

describe("Scatter", () => {
  afterEach(() => vi.restoreAllMocks());
  const names = () => within(screen.getByRole("figure")).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
  const HINT = "Point at a mark, or press it, to read which index it is.";

  it("is a named figure with a button for every index, and says which is the best trade", () => {
    render(<Scatter label="Recall against time" indexes={FIVE} />);
    expect(screen.getByRole("figure", { name: "Recall against time" })).toBeTruthy();
    expect(names()).toHaveLength(5);
    expect(names().filter((name) => name?.endsWith("Best trade."))).toEqual(["Graph: finds 99.4% of the true nearest in 0.062 ms a question, 6.5 times as fast as the exact scan. Best trade."]);
    // The best trade and the exact scan are named, and here the others have room for a name too.
    expect(["Graph", "Exact scan", "Clusters", "Compressed", "Clusters + compressed"].map((name) => screen.queryByText(name) !== null)).toEqual([true, true, true, true, true]);
    expect(screen.getByText("6.5×")).toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it("keeps the index that was pressed in words, until it is pressed again", () => {
    render(<Scatter label="Recall against time" indexes={FIVE} />);
    const button = screen.getByRole("button", { name: /^Clusters: / });
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/^Clusters: finds 97\.6%/)).toBeTruthy();
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it("keeps the room of its longest sentence under it, so that nothing below moves while someone points", () => {
    render(<Scatter label="Recall against time" indexes={FIVE} />);
    const sentence = screen.getByText(HINT).parentElement;
    expect(sentence).toHaveAttribute("data-longest", "Clusters + compressed: finds 74% of the true nearest in 0.048 ms a question, 8.3 times as fast as the exact scan.");
    expect(sentence).toHaveClass("max-w-[50ch]", "after:invisible", "after:content-[attr(data-longest)]");
  });

  it("goes by the mark nearest to the pointer, however close others stand", () => {
    render(<Scatter label="Recall against time" indexes={SAME} />);
    const at = (name: string) => {
      const { left, top } = screen.getByRole("button", { name: new RegExp(`^Index ${name}: `) }).style;
      return { clientX: Number.parseFloat(left) + 3, clientY: Number.parseFloat(top) + 2 };
    };
    const field = screen.getByRole("button", { name: /^Index pq: / }).parentElement!;
    for (const kind of ["flat", "ivf", "hnsw", "pq", "ivfpq"]) {
      fireEvent.pointerMove(field, at(kind));
      expect(screen.getByText(new RegExp(`^Index ${kind}: finds`))).toBeInTheDocument();
    }
    fireEvent.click(field, at("ivf"));
    expect(screen.getByRole("button", { name: /^Index ivf: / })).toHaveAttribute("aria-pressed", "true");
    // Far from every mark there is nothing to read, and what was pressed stays.
    fireEvent.pointerMove(field, { clientX: 5, clientY: 300 });
    expect(screen.getByText(/^Index ivf: finds/)).toBeInTheDocument();
    fireEvent.click(field, { clientX: 5, clientY: 300 });
    expect(screen.getByRole("button", { name: /^Index ivf: / })).toHaveAttribute("aria-pressed", "true");
  });

  it("puts an index in words while the focus is on it", () => {
    render(<Scatter label="Recall against time" indexes={FIVE} />);
    fireEvent.focus(screen.getByRole("button", { name: /^Compressed: / }));
    expect(screen.getByText(/^Compressed: finds 81%/)).toBeTruthy();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("shows a mark for every index, and a long name on two lines", () => {
    render(<Scatter label="Recall against time" indexes={[...ALIKE, index("opqivfpq", 0.97, 0.04, long(512))]} />);
    const buttons = screen.getAllByRole("button", { name: /true nearest/ });
    expect(buttons).toHaveLength(8);
    // Same colour, other shape: the marks of the three kinds of clusters.
    const shape = (name: RegExp) => screen.getByRole("button", { name }).querySelector("svg path:last-child")!.getAttribute("d");
    expect(new Set([/^Clusters, /, /^Two-part/, /^Clusters via/].map(shape)).size).toBe(3);
    expect(screen.getByText(long(512))).toHaveClass("line-clamp-2");
    expect(screen.getByText("Exact scan")).toHaveClass("truncate");
  });

  it("shows the mark of each name in a stack, and the names that are not in one without it", () => {
    render(<Scatter label="Recall against time" indexes={[index("flat", 1, 0.055, "Exact scan"), index("ivf", 1, 0.055, "Clusters"), index("hnsw", 1, 0.03, "Graph")]} />);
    const marks = (text: string) => [...screen.getByText(text).parentElement!.querySelectorAll<HTMLElement>(":scope > [data-key]")].map((mark) => mark.style.left);
    // In the room before the name, not on it.
    expect([marks("Exact scan"), marks("Clusters"), marks("Graph")]).toEqual([["-20px"], ["-20px"], []]);
    expect(names()).toHaveLength(3);
  });

  it("keeps the names beside the buttons: a button is its mark, and says by itself what it is", () => {
    render(<Scatter label="Recall against time" indexes={[index("flat", 1, 0.055, "Exact scan"), index("ivf", 1, 0.055, "Clusters"), index("hnsw", 1, 0.03, "Graph")]} />);
    // A name of another mark written inside a button would be part of what the button shows and not of what it is called.
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["", "", ""]);
    for (const name of ["Exact scan", "Clusters", "Graph"]) expect(screen.getByText(name).closest("[aria-hidden=true]")).not.toBeNull();
  });

  it("is a chart on a phone too, and lower there", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
    const drawn = (wide: number) => {
      width.mockReturnValue(wide);
      const { container, unmount } = render(<Scatter label="Recall against time" indexes={TWELVE} />);
      const [svg] = container.querySelectorAll("svg");
      const size = [svg.getAttribute("width"), svg.getAttribute("height"), screen.getAllByRole("button").length];
      unmount();
      return size;
    };
    expect([drawn(326), drawn(700)]).toEqual([["326", "340", 12], ["700", "400", 12]]);
  });

  it("names under the chart, after its mark, whichever has no name in it, as on a phone", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(328);
    const listed = () => screen.queryAllByRole("listitem", { hidden: true }).map((item) => item.textContent);
    const { unmount } = render(<Scatter label="Recall against time" indexes={FOURTEEN} />);
    const { rest } = plotOf(FOURTEEN, 328, 340);
    expect(listed()).toEqual(rest.map(({ text }) => text));
    expect(screen.getByText("The other marks, from left to right:")).toBeInTheDocument();
    // The mark says which one it is, so it is the one in the plot.
    const shape = (element: Element) => element.querySelector("svg path:last-child")!.getAttribute("d");
    const item = screen.getByText("Signatures").closest("li")!;
    const button = screen.getByRole("button", { name: /^Signatures, 384 bits: / });
    expect(shape(item)).toBe(shape(button));
    expect(item).not.toHaveClass("text-fg");
    fireEvent.click(button);
    expect(item).toHaveClass("text-fg");
    unmount();
    // Nobody hears it twice: the button of each mark has its whole name.
    expect(item.closest("[aria-hidden=true]")).not.toBeNull();

    width.mockReturnValue(720);
    const { rerender } = render(<Scatter label="Recall against time" indexes={FOURTEEN} />);
    expect([listed(), screen.queryByText("The other mark:") !== null]).toEqual([["Two-part clusters"], true]);
    rerender(<Scatter label="Recall against time" indexes={FIVE} />);
    expect([listed(), screen.queryByText(/^The other mark/)]).toEqual([[], null]);
  });

  it("says under the chart what the marked corner is, if it could not be said in it", () => {
    const said = () => screen.getAllByText(/^Clearly faster than the exact scan/).map((element) => element.tagName.toLowerCase());
    const { rerender } = render(<Scatter label="Recall against time" indexes={FIVE} />);
    expect(said()).toEqual(["tspan"]);
    rerender(<Scatter label="Recall against time" indexes={[index("flat", 1, 0.15, "Exact scan"), index("ivf", 0.97, 0.5, "Clusters")]} />);
    expect(said()).toEqual(["p"]);
  });

  it("says under the chart what is shaded, where an index is about as fast as the exact scan", () => {
    const { rerender, container } = render(<Scatter label="Recall against time" indexes={FIVE} />);
    const said = () => [screen.queryByText("About as fast as the exact scan") !== null, container.querySelector("[data-same]") !== null];
    expect(said()).toEqual([false, false]);
    rerender(<Scatter label="Recall against time" indexes={[index("flat", 1, 0.05, "Exact scan"), index("ivf", 0.97, 0.03, "Clusters")]} />);
    expect(said()).toEqual([true, true]);
    expect(screen.queryByText(/^Clearly faster/)).toBeNull();
  });

  it("calls none the best when none finds enough", () => {
    render(<Scatter label="Recall against time" indexes={[index("pq", 0.52, 0.1), index("ivfpq", 0.71, 0.4, "Both")]} />);
    expect(screen.queryByText("Best trade")).toBeNull();
    expect(names()).toContain("Both: finds 71% of the true nearest in 0.4 ms a question.");
  });

  it("holds with one index, and says so with none", () => {
    const { rerender } = render(<Scatter label="Recall against time" indexes={[FIVE[1]]} />);
    expect(names()).toEqual(["Clusters: finds 97.6% of the true nearest in 0.09 ms a question."]);
    rerender(<Scatter label="Recall against time" indexes={[]} />);
    expect(screen.getByText("Nothing has been measured yet.")).toBeTruthy();
  });
});
