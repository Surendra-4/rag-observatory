import { describe, expect, it } from "vitest";
import { highest, stopsOf } from "@/components/indexes/lab/stops";
import { checkParams, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";

const spec = (kind: IndexKind, key: string) => recipeFor(kind).params.find((one) => one.key === key)!;

describe("the end of a slider", () => {
  it("is where the passages or the other settings allow no more", () => {
    const [ivf, pq] = [recipeFor("ivf"), recipeFor("pq")];
    expect(highest(ivf, spec("ivf", "nlist"), { nlist: 5, nprobe: 3 }, 26, 384)).toBe(26);
    expect(highest(ivf, spec("ivf", "nlist"), { nlist: 5, nprobe: 3 }, 5000, 384)).toBe(1024);
    expect(highest(ivf, spec("ivf", "nprobe"), { nlist: 5, nprobe: 3 }, 26, 384)).toBe(5);
    expect(highest(pq, spec("pq", "m"), { m: 2, nbits: 4, rerank: 0 }, 26, 6)).toBe(6);
  });

  it("is the lowest value when there is no choice", () => {
    expect(highest(recipeFor("ivf"), spec("ivf", "nlist"), { nlist: 1, nprobe: 1 }, 1, 384)).toBe(1);
  });
});

describe("the stops of a slider", () => {
  it("are all values when they are few", () => {
    expect(stopsOf(spec("ivf", "nlist"), 7, [5])).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(stopsOf(spec("hnsw", "efConstruction"), 500, [])).toHaveLength(50);
    expect(stopsOf(spec("ivf", "nlist"), 1, [1])).toEqual([1]);
  });

  it("lie further apart the higher they are when there are many, and never miss the ones that matter", () => {
    const stops = stopsOf(spec("ivf", "nlist"), 1000, [37, 700]);
    expect(stops.slice(0, 14)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24]);
    expect(stops).toEqual(expect.arrayContaining([37, 700, 1000]));
    expect(stops.length).toBeLessThan(50);
    expect(stops).toEqual([...new Set(stops)].sort((a, b) => a - b));
  });

  it("are all values a setting can have, whatever the index and the number of passages", () => {
    for (const kind of ["ivf", "hnsw", "pq", "ivfpq"] as const) {
      const recipe = recipeFor(kind);
      for (const count of [1, 26, 1000, 20_000]) {
        const settings = suggestedParams(recipe, count, 384);
        for (const one of recipe.params) {
          const stops = stopsOf(one, highest(recipe, one, settings, count, 384), [settings[one.key]]);
          expect(stops.filter((value) => checkParams(recipe, { ...settings, [one.key]: value }, count, 384).some(({ key }) => key === one.key)), `${kind} ${one.key} for ${count}`).toEqual([]);
        }
      }
    }
  });
});
