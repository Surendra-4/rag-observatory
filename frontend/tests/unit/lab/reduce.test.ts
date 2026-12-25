import { describe, expect, it, vi } from "vitest";
import type { Settings } from "@/lib/lab/parts";
import { sampleOf } from "@/lib/lab/parts/matrix";
import { pca } from "@/lib/lab/parts/reduce";
import type { Vectors } from "@/lib/lab/types";
import { dot, rng, row } from "@/lib/lab/vectors";
import { changeAll, repeated } from "./changed";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";

// Every test here computes without a pause: a time limit could only fail one that is right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0 });

const { stored, questions } = collection(1000, 48, 20, 1);
const few = collection(40, 64, 5, 1);

/** For every question, the numbers of the k most similar vectors, the best first. */
function ranked(vectors: Vectors, asked: Vectors, k: number): number[][] {
  return rowsOf(asked).map((question) => exactHits(vectors, question, k).map((hit) => hit.id));
}

/** The share of the true nearest ten that an exact search over the changed vectors finds. */
function shareFound(pca_d: number): number {
  const part = pca.train(stored, { pca_d }, 1);
  const truth = ranked(stored, questions, 10);
  const found = ranked(changeAll(part, stored), changeAll(part, questions), 10);
  return found.flatMap((ids, i) => ids.filter((id) => truth[i].includes(id))).length / (10 * questions.count);
}

describe("pca", () => {
  it("keeps what a vector has along the directions that vary most, and drops what it has along the others", () => {
    // Of 24 numbers the first 8 vary most. One of these is mixed with a weak one, so that not every direction is simply a number.
    const random = rng(1);
    const mixed = (x: number[]) => [0.6 * x[0] - 0.8 * x[20], ...x.slice(1, 20), 0.8 * x[0] + 0.6 * x[20], ...x.slice(21)];
    const rows = Array.from({ length: 400 }, () => mixed(Array.from({ length: 24 }, (_, d) => (d < 8 ? 30 - d : 3) * (random() - 0.5))));
    const part = pca.train({ data: Float32Array.from(rows.flat()), dim: 24, count: 400 }, { pca_d: 8 }, 1);

    const strong = Array.from({ length: 24 }, (_, d) => (d < 8 ? d + 1 : 0));
    const both = strong.map((x, d) => (d < 8 ? x : 3));
    const [ofStrong, ofBoth] = rowsOf(changeAll(part, { data: Float32Array.from([...mixed(strong), ...mixed(both)]), dim: 24, count: 2 }));
    // The strong part alone has a length of 14.3, the weak part 12: if that were kept, they would agree by 0.77 only.
    expect(dot(ofStrong, 0, ofBoth, 0, 8)).toBeGreaterThan(0.99);
  });

  it("finds more the more numbers are kept, and everything when all are", () => {
    // Measured with five seeds, for 8, 16, 24, 32 and 48 of 48 numbers: 39 to 45, 65 to 73, 89 to 92, 98 to 99 and 100 of the 100 nearest.
    const shares = [8, 16, 24, 32, 48].map(shareFound);
    [0.3, 0.55, 0.82, 0.94, 1].forEach((least, i) => expect(shares[i]).toBeGreaterThanOrEqual(least));
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
  });

  it("ranks n vectors just as whole ones when it keeps n - 1 numbers, since they differ along no more directions", () => {
    const random = rng(1);
    const scattered = (count: number) => vectorsOf(Array.from({ length: count }, () => Array.from({ length: 20 }, random)));
    const [twelve, asked] = [scattered(12), scattered(30)];
    const rankedWith = (pca_d: number) => {
      const part = pca.train(twelve, { pca_d }, 1);
      return ranked(changeAll(part, twelve), changeAll(part, asked), 12);
    };
    expect(rankedWith(11)).toEqual(ranked(twelve, asked, 12));
    expect(rankedWith(10)).not.toEqual(ranked(twelve, asked, 12));
  });

  it.each<[string, Vectors]>([
    ["more vectors than numbers", stored],
    ["fewer vectors than numbers", few.stored],
    ["vectors that are all the same", vectorsOf(Array.from({ length: 30 }, () => [3, 1, 4, 1, 5, 9, 2, 6, 5, 3]))],
    ["one vector", vectorsOf([[3, 1, 4, 1, 5, 9, 2, 6, 5, 3]])],
  ])("gives every vector length 1 again, learned from %s", (_, vectors) => {
    const part = pca.train(vectors, { pca_d: 8 }, 1);
    for (const changed of rowsOf(changeAll(part, collection(50, vectors.dim, 5, 9).stored))) {
      expect(changed).toHaveLength(8);
      expect(Math.hypot(...changed)).toBeCloseTo(1, 6);
    }
  });

  it("leaves a vector of zeros at zero, whatever it was learned from", () => {
    const zeros = { data: new Float32Array(48), dim: 48, count: 1 };
    for (const vectors of [stored, zeros, { ...zeros, data: new Float32Array(0), count: 0 }]) {
      expect(changeAll(pca.train(vectors, { pca_d: 8 }, 1), zeros).data).toEqual(new Float32Array(8));
    }
  });

  it("says how many numbers will be left before it is trained: as asked, within the range, and never more than there are", () => {
    for (const [settings, dim, kept] of [
      [{ pca_d: 16 }, 48, 16],
      [{ pca_d: 64 }, 48, 48],
      [{ pca_d: 2 }, 48, 8],
      [{ pca_d: 2 }, 5, 5],
      [{}, 48, 16],
    ] as [Settings, number, number][]) {
      expect(pca.dimAfter?.(settings, dim)).toBe(kept);
      expect(pca.train(collection(20, dim, 3, 1).stored, settings, 1).dim).toBe(kept);
    }
    expect(pca.dimAfter?.({ pca_d: 500 }, 768)).toBe(384);
  });

  it("learns the same directions from the same vectors, and from 10,000 at most", () => {
    const many = repeated(stored, 12_345);
    const [ofAll, again, ofSample] = [many, many, sampleOf(many, 10_000, 5)].map((vectors) => changeAll(pca.train(vectors, {}, 5), questions).data);
    expect(again).toEqual(ofAll);
    expect(ofSample).toEqual(ofAll);
  });

  it("writes one vector where it is told to, and changes nothing else", () => {
    const part = pca.train(few.stored, { pca_d: 16 }, 1);
    const from = few.stored.data.slice();
    const to = new Float32Array(3 * 16).fill(7);
    part.apply(from, 5 * 64, to, 16);
    expect(to.subarray(16, 32)).toEqual(row(changeAll(part, few.stored), 5));
    expect([...to.subarray(0, 16), ...to.subarray(32)]).toEqual(new Array(32).fill(7));
    expect(from).toEqual(few.stored.data);
  });

  it("states the size of its directions, and says when it is done", () => {
    const told: number[] = [];
    expect(pca.train(few.stored, { pca_d: 16 }, 1, (done) => told.push(done)).bytes).toBe(16 * 64 * 4);
    expect(told).toEqual([1]);
  });

  it("suggests a third of the numbers, and is written as FAISS writes it", () => {
    expect(pca.params.map((spec) => spec.key)).toEqual(["pca_d"]);
    expect([4, 16, 128, 384, 768, 1536].map((dim) => pca.params[0].suggest?.(1000, dim))).toEqual([8, 8, 48, 128, 256, 384]);
    expect(pca.factory({ pca_d: 64 })).toBe("PCA64");
  });
});
