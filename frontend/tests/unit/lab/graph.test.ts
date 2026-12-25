import { describe, expect, it, vi } from "vitest";
import { hnsw } from "@/lib/lab/hnsw";
import type { Settings } from "@/lib/lab/parts";
import { graph } from "@/lib/lab/parts/graph";
import type { SearchStep, Vectors } from "@/lib/lab/types";
import { TopK, dot } from "@/lib/lab/vectors";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";

// Every test here computes without a pause, so a time limit could only fail one that is right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0 });

const { stored, questions } = collection(800, 24, 12, 1);
const built = graph.build(stored, {}, 1);

/** Scores by the real vectors. */
const truly = ({ data, dim }: Vectors, question: Float32Array) => (id: number) => dot(question, 0, data, id * dim, dim);

/** Scores by vectors of which every number was rounded to one of a few steps, as short codes do. It takes them down once and never reads the vectors again. */
function roughly({ data, dim }: Vectors): (question: Float32Array) => (id: number) => number {
  const short = Float32Array.from(data, (x) => Math.round(x * 4));
  return (question) => (id) => dot(question, 0, short, id * dim, dim);
}

describe("the graph as a part", () => {
  it("walked with the true similarity, gives what the graph index gives, step by step", () => {
    const both: Settings[] = [{}, { M: 5, efConstruction: 30 }];
    for (const settings of both) {
      const part = graph.build(stored, settings, 3);
      const index = hnsw.build(stored, settings, 3);
      expect(index.anatomy()).toEqual({ kind: "hnsw", ...part.anatomy() });
      expect(part.bytes).toBe(index.bytes);
      for (const question of rowsOf(questions)) {
        const work = { compared: 0 };
        const steps: SearchStep[] = [];
        const hits = part.search(truly(stored, question), 40, work, steps).slice(0, 10);
        expect({ hits, ...work, passages: work.compared, steps }).toEqual(index.search(question, 10, { efSearch: 40, explain: true }));
      }
    }
  });

  it("hands out every candidate, best first, with the score it was given", () => {
    for (const question of rowsOf(questions)) {
      const score = roughly(stored)(question);
      const found = built.search(score, 50, { compared: 0 });
      expect(found).toHaveLength(50);
      expect(new Set(found.map((hit) => hit.id)).size).toBe(50);
      expect(found.map((hit) => hit.score)).toEqual(found.map((hit) => score(hit.id)).sort((a, b) => b - a));
    }
  });

  it("walked with a rougher scorer, still finds most of the true nearest", () => {
    const rough = roughly(stored);
    let ofAll = 0;
    let ofGraph = 0;
    let agreed = 0;
    for (const question of rowsOf(questions)) {
      const score = rough(question);
      const nearest = new Set(exactHits(stored, question, 10).map((hit) => hit.id));
      const best = new TopK(10);
      for (let id = 0; id < stored.count; id++) best.offer(id, score(id));
      const roughest = new Set(best.sorted().map((hit) => hit.id));
      const found = built.search(score, 64, { compared: 0 }).map((hit) => hit.id);
      ofAll += [...roughest].filter((id) => nearest.has(id)).length;
      ofGraph += found.filter((id) => nearest.has(id)).length;
      agreed += found.slice(0, 10).filter((id) => roughest.has(id)).length;
    }
    const all = 10 * questions.count;
    // The scorer alone gets a good part of them wrong, or this would show nothing.
    expect(ofAll / all).toBeLessThan(0.8);
    // The walk loses hardly any of those that the scorer likes best, and with 64 candidates it holds nearly all true ones.
    expect(agreed / all).toBeGreaterThan(0.95);
    expect(ofGraph / all).toBeGreaterThan(0.95);
  });

  it("needs the vectors only to be built", () => {
    const own = { ...stored, data: stored.data.slice() };
    const part = graph.build(own, {}, 1);
    const rough = roughly(own);
    own.data.fill(0);
    for (const question of rowsOf(questions)) {
      expect(part.search(rough(question), 20, { compared: 0 })).toEqual(built.search(rough(question), 20, { compared: 0 }));
    }
  });

  it("scores no vector twice, and adds what it scored to the work there was", () => {
    for (const question of rowsOf(questions)) {
      const scored: number[] = [];
      const work = { compared: 7 };
      built.search((id) => (scored.push(id), truly(stored, question)(id)), 30, work);
      expect(new Set(scored).size).toBe(scored.length);
      expect(work.compared).toBe(7 + scored.length);
      expect(scored.length).toBeLessThan(0.5 * stored.count);
    }
  });

  it("finds everything when asked for as many candidates as there are vectors, or more", () => {
    const [question] = rowsOf(questions);
    for (const ef of [stored.count, 1e12]) {
      expect(built.search(truly(stored, question), ef, { compared: 0 })).toEqual(exactHits(stored, question, stored.count));
    }
  });

  it("works for no vector, for one, and for many that are the same", () => {
    const work = { compared: 0 };
    const steps: SearchStep[] = [];
    const none = graph.build({ data: new Float32Array(0), dim: 4, count: 0 }, {}, 1);
    expect(none.search(() => 1, 5, work, steps)).toEqual([]);
    expect({ ...work, steps }).toEqual({ compared: 0, steps: [] });
    expect(none.anatomy().levels).toBe(0);

    expect(graph.build(vectorsOf([[3, 4]]), {}, 1).search(() => 0.5, 5, work)).toEqual([{ id: 0, score: 0.5 }]);

    const same = vectorsOf(Array.from({ length: 300 }, () => [1, 2, 3]));
    const found = graph.build(same, { M: 2 }, 1).search((id) => -id, 300, work);
    expect(found.map((hit) => hit.id)).toEqual(Array.from({ length: 300 }, (_, id) => id));
  });

  it("gives the same graph for the same seed, and another for another", () => {
    expect(graph.build(stored, {}, 1).anatomy()).toEqual(built.anatomy());
    expect(graph.build(stored, {}, 2).anatomy()).not.toEqual(built.anatomy());
  });

  it("uses the default for a missing setting, keeps the others within their range, and writes itself as FAISS does", () => {
    const small = { ...stored, count: 200 };
    expect(graph.params.map((param) => param.key)).toEqual(["M", "efConstruction", "efSearch"]);
    expect(graph.build(small, {}, 1).anatomy()).toEqual(graph.build(small, { M: 16, efConstruction: 100 }, 1).anatomy());
    expect(graph.build(small, { M: 1000 }, 1).anatomy().M).toBe(64);
    expect(graph.build(small, { M: 0 }, 1).anatomy().M).toBe(2);
    expect(graph.factory({ M: 32, efConstruction: 40, efSearch: 16 })).toBe("HNSW32");
  });
});
