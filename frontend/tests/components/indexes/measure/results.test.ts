import { describe, expect, it } from "vitest";
import type { Asked } from "@/components/indexes/lab/measure/questions";
import { comparedIn, howSearched, measuredOf, remember, runsOf, searchSpecs, sideBySide, verdict, whatMoved, type Run } from "@/components/indexes/lab/measure/results";
import type { Settings } from "@/lib/lab/parts";
import type { Benchmark } from "@/lib/lab/client";
import type { IndexKind } from "@/lib/lab/types";
import { benchmarkOf, indexOf } from "../madeUp";

const ASKED: Asked = { source: "past", list: ["One?", "Two?"], k: 10 };
const OTHERS: Asked = { ...ASKED, k: 3 };
const CLUSTERS = { kind: "ivf", params: { nlist: 32 }, count: 1000 } as const;

/** Measured with these settings, after `before`. */
function measured(settings: Record<string, number>, before: Benchmark | null = null, asked = ASKED, recall = 0.9): Benchmark {
  const benchmark = benchmarkOf({ settings, recall });
  remember(benchmark, asked, before);
  return benchmark;
}

describe("the runs of an index", () => {
  it("are kept for every setting it was measured with, the latest first", () => {
    const four = measured({ nprobe: 4 });
    const one = measured({ nprobe: 1 }, four);
    expect(runsOf(one)).toEqual([one, four]);
  });

  it("have each setting once: measured again, the newer numbers count", () => {
    const four = measured({ nprobe: 4 });
    const one = measured({ nprobe: 1 }, four);
    const again = measured({ nprobe: 4 }, one);
    expect(runsOf(again)).toEqual([again, one]);
  });

  it("begin anew with other questions", () => {
    const four = measured({ nprobe: 4 });
    const other = measured({ nprobe: 1 }, four, OTHERS);
    expect(runsOf(other)).toEqual([other]);
  });
});

describe("side by side", () => {
  it("stand all runs with the questions that were asked last, by index and setting", () => {
    const clusters = indexOf("ivf", { benchmark: measured({ nprobe: 1 }, measured({ nprobe: 4 })) });
    const graph = indexOf("hnsw", { benchmark: measured({ efSearch: 64 }) });
    const { asked, runs } = sideBySide([clusters, graph]);
    expect(asked).toEqual(ASKED);
    expect(runs.map(({ name }) => name)).toEqual(["Clusters, 32 cells, 1 searched", "Clusters, 32 cells, 4 searched", "Graph, 16 links"]);
    expect(new Set(runs.map(({ id }) => id)).size).toBe(3);
    expect(measuredOf(runs)[2]).toMatchObject({ kind: "hnsw", name: "Graph, 16 links", recall: 0.9, ms: 1 });
  });

  it("an index measured with other questions, or not at all, stands without numbers", () => {
    const early = indexOf("ivf", { benchmark: measured({ nprobe: 4 }) });
    const late = indexOf("flat", { benchmark: measured({}, null, OTHERS) });
    const { asked, runs } = sideBySide([early, late, indexOf("pq")]);
    expect(asked).toEqual(OTHERS);
    expect(runs.map(({ benchmark }) => benchmark !== null)).toEqual([false, true, false]);
    expect(measuredOf(runs)).toHaveLength(1);
  });

  it("nothing was asked before the first benchmark", () => {
    expect(sideBySide([indexOf("ivf")]).asked).toBeNull();
  });
});

describe("the result in words", () => {
  const run = (kind: IndexKind, count: number, recall: number, median: number): Run => {
    const index = indexOf(kind, { count });
    return { id: kind, index, name: index.name, benchmark: benchmarkOf({ recall, median }) };
  };

  it("at a newcomer's size: every index finds everything, none is worth its while, and the stress test shows what they are for", () => {
    expect(verdict([run("ivf", 26, 1, 0.022), run("hnsw", 26, 1, 0.21), run("flat", 26, 1, 0.06)])).toEqual({
      title: "Best trade: the exact scan", small: true,
      text: "It takes 0.06\u00a0ms a question, which is already instant. With 26 passages every index here finds everything, and none is even a tenth of a millisecond faster.",
    });
  });

  it("does not say so of indexes that miss something", () => {
    expect(verdict([run("ivf", 26, 0.98, 0.022), run("flat", 26, 1, 0.06)])!.text).toBe(
      "It takes 0.06\u00a0ms a question, which is already instant. None that finds at least 95% of the true nearest is even a tenth of a millisecond faster.",
    );
  });

  it("names a faster index with what it finds and takes, and still says that the scan is instant", () => {
    expect(verdict([run("hnsw", 1000, 0.994, 0.062), run("pq", 1000, 0.81, 0.05), run("flat", 1000, 1, 0.4)])).toEqual({
      title: "Best trade: Graph, 16 links", small: true,
      text: "The fastest that finds at least 95% of the true nearest: 99.4% in 0.062\u00a0ms a question, 6.5 times as fast as the exact scan. But the exact scan takes 0.4\u00a0ms, which is already instant.",
    });
  });

  it("names all that are about as fast, and does not say which of them is the fastest", () => {
    const { title, text } = verdict([run("ivf", 1000, 0.96, 0.05), run("hnsw", 1000, 0.99, 0.09), run("imi", 1000, 0.97, 0.12), run("flat", 1000, 1, 0.4)])!;
    expect(title).toBe("Best trade: Graph, 16 links");
    expect(text).toMatch(/^One of the fastest that find at least 95% of the true nearest: 99% in 0\.09\u00a0ms a question, 4\.4 times as fast as the exact scan\. imi \(97%\) and Clusters, 32 cells \(96%\) are about as fast\. But /);
    expect(verdict([run("ivf", 1000, 0.96, 0.05), run("hnsw", 1000, 0.99, 0.09), run("flat", 1000, 1, 0.4)])!.text).toContain(" Clusters, 32 cells (96%) is about as fast. ");
  });

  it("does not speak of a tenth of a millisecond where a slow exact scan is beaten by more, and still not clearly", () => {
    expect(verdict([run("ivf", 9000, 0.98, 20.1), run("flat", 9000, 1, 20.3)])!.text).toBe("It takes 20\u00a0ms a question. None that finds at least 95% of the true nearest is clearly faster.");
  });

  it("sends nobody to the stress test whose own library makes the scan slow", () => {
    expect(verdict([run("hnsw", 50_000, 0.97, 1.2), run("flat", 50_000, 1, 48)])).toMatchObject({ small: false, text: expect.not.stringContaining("instant") });
  });

  it("is nothing before there are two to compare", () => {
    expect(verdict([run("flat", 26, 1, 0.06), { ...run("ivf", 26, 1, 1), benchmark: null }])).toBeNull();
  });
});

describe("how many passages were compared", () => {
  const compared = (comparedShare: number, count = 26) => comparedIn({ ...benchmarkOf(), comparedShare }, { count });
  it("is never more than there are, and all of them only where it is all", () => {
    expect([compared(1), compared(17.4 / 26), compared(25.9 / 26), compared(1, 3000)]).toEqual(["all 26", "17", "25", "all 3,000"]);
  });
});

describe("a setting in words", () => {
  const how = (kind: IndexKind, settings: Settings, { k = 10, count = 1000 } = {}) => howSearched({ kind, count }, { k, settings });

  it("says how an index was searched, after a name that says how many cells it has", () => {
    const settings: Settings[] = [{}, { nprobe: 6 }, { efSearch: 64 }, { nprobe: 6, rerank: 50 }, { rerank: 0 }];
    expect(settings.map((one) => how("ivf", one))).toEqual(["", "6 searched", "64 candidates", "6 searched, 50 re-checked", "none re-checked"]);
    expect(how("ivfhnsw", { nprobe: 17, quantizer_efSearch: 26 })).toBe("17 searched, 26 candidate cells");
    expect(how("trees", { search_k: 350 })).toBe("350 candidates");
  });

  it("counts what was done: all there are and no more, and at least as many as were to be found", () => {
    expect(how("pq", { rerank: 30 }, { k: 3, count: 26 })).toBe("all 26 re-checked");
    expect(how("trees", { search_k: 60 }, { k: 3, count: 26 })).toBe("all 26 candidates");
    expect(how("hnswpq", { efSearch: 4, rerank: 1 })).toBe("10 candidates, 10 re-checked");
    expect(how("hnsw", { efSearch: 1 }, { k: 1 })).toBe("1 candidate");
  });

  it("says of someone's own index what was searched, since its name has no numbers", () => {
    expect(how("custom", { nprobe: 9, rerank: 100 })).toBe("9 cells searched, 100 re-checked");
    expect(how("custom", { nprobe: 1 })).toBe("1 cell searched");
  });

  it("only the settings of a search can be changed without building again", () => {
    expect(searchSpecs({ kind: "ivfpq", params: {} }).map(({ key }) => key)).toEqual(["nprobe", "rerank"]);
    expect(searchSpecs({ kind: "flat", params: {} })).toEqual([]);
  });

  it("someone's own index has the search settings of the parts it is made of, each once", () => {
    const own = (sort: number, keep: number, visit: number) => searchSpecs({ kind: "custom", params: { change: 0, sort, keep, visit } }).map(({ key }) => key);
    expect(own(1, 1, 0)).toEqual(["nprobe", "rerank"]);
    expect(own(2, 0, 0)).toEqual(["nprobe", "quantizer_efSearch"]);
    expect(own(0, 2, 1)).toEqual(["efSearch", "rerank"]);
  });

  it("says what a change moved, and what it left as it was", () => {
    const now = benchmarkOf({ settings: { nprobe: 1 }, recall: 0.783, median: 0.031, compared: 28.6 });
    const before = benchmarkOf({ settings: { nprobe: 4 }, recall: 0.867, median: 0.42, compared: 89.2 });
    expect(whatMoved(CLUSTERS, [now, before])).toBe(
      "Cells searched 1 instead of 4: recall went from 86.7% to 78.3%, time per question went from 0.42\u00a0ms to 0.031\u00a0ms, and passages compared went from 89 to 29.",
    );
    expect(whatMoved(CLUSTERS, [now, { ...before, recall: 0.783 }])).toContain("recall is still 78.3%");
  });

  it("does not make a gain or a loss of two times that are about the same", () => {
    const run = (nprobe: number, median: number) => benchmarkOf({ settings: { nprobe }, median });
    expect(whatMoved(CLUSTERS, [run(1, 0.031), run(4, 0.071)])).toContain("time per question is about the same (0.071\u00a0ms, then 0.031\u00a0ms), and");
    expect(whatMoved(CLUSTERS, [run(1, 0.031), run(4, 0.031)])).toContain("time per question is still 0.031\u00a0ms, and");
  });

  it("names a setting that only one part of someone's own index has", () => {
    const run = (quantizer_efSearch: number, compared: number) => benchmarkOf({ settings: { nprobe: 9, quantizer_efSearch }, compared });
    expect(whatMoved({ kind: "custom", params: { change: 0, sort: 2, keep: 0, visit: 0 }, count: 1000 }, [run(9, 200), run(18, 240)])).toMatch(/^Candidate cells 9 instead of 18: /);
  });

  it("says which run the device was busy in, when fewer comparisons took clearly longer", () => {
    const run = (nprobe: number, median: number, compared: number) => benchmarkOf({ settings: { nprobe }, median, compared });
    const moved = (now: Benchmark, before: Benchmark) => whatMoved(CLUSTERS, [now, before]);
    const busy = "Fewer comparisons should take less time, so this device was busy with something else in the run with 2. Measure that one again.";
    expect(moved(run(7, 0.63, 132), run(2, 0.76, 52))).toContain(busy);
    expect(moved(run(2, 0.76, 52), run(7, 0.63, 132))).toContain(busy);
    expect(moved(run(7, 0.7, 132), run(2, 0.76, 52))).not.toContain("busy");
    expect(moved(run(7, 0.63, 132), run(2, 0.31, 52))).not.toContain("busy");
    expect(moved(run(7, 0.63, 132), run(6, 0.76, 132))).not.toContain("busy");
    // So little lies between two times in a small library that it says nothing about the device.
    expect(moved(run(7, 0.03, 26), run(2, 0.05, 12))).not.toContain("busy");
    expect(moved(run(7, 0.63, 132), run(6, 0.63, 132))).toMatch(/passages compared are still 132\.$/);
  });

  it("does not hold comparisons of two kinds against each other: a code takes less time than a full vector", () => {
    const run = (nprobe: number, rerank: number, median: number, compared: number) => benchmarkOf({ settings: { nprobe, rerank }, median, compared });
    expect(whatMoved({ kind: "ivfpq", params: {}, count: 1000 }, [run(16, 0, 0.2, 266), run(1, 100, 0.4, 132)])).toBe(
      "Cells searched 16 instead of 1, Passages re-checked 0 instead of 100: recall is still 100%, time per question went from 0.4\u00a0ms to 0.2\u00a0ms, and passages compared went from 132 to 266.",
    );
  });

  it("says nothing of a first run", () => {
    expect(whatMoved(CLUSTERS, [benchmarkOf()])).toBeNull();
    expect(whatMoved(CLUSTERS, [])).toBeNull();
  });
});
