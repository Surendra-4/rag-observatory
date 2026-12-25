import { describe, expect, it } from "vitest";
import { kmeans, nearestCentres } from "@/lib/lab/kmeans";
import { dot, rng } from "@/lib/lab/vectors";
import { rowsOf, vectorsOf } from "./collection";

/** Points close around each of these middles, one group after the other. */
function groupsAround(middles: number[][], each: number, seed: number): Float32Array {
  const random = rng(seed);
  const near = (middle: number[]) => middle.map((x) => x + (random() - 0.5) / 10);
  return Float32Array.from(middles.flatMap((middle) => Array.from({ length: each }, () => near(middle)).flat()));
}

function scattered(count: number, dim: number, seed: number): Float32Array {
  const random = rng(seed);
  return Float32Array.from({ length: count * dim }, () => random() * 2 - 1);
}

/** The rows as plain lists, in an order of their own, so that two sets of centres can be compared. */
function listed(rows: Float32Array, dim: number): number[][] {
  const lists = Array.from({ length: rows.length / dim }, (_, i) => Array.from(rows.subarray(i * dim, (i + 1) * dim)));
  return lists.sort((a, b) => a.map((x, i) => x - b[i]).find((difference) => difference !== 0) ?? 0);
}

const middles = [10, 20, 30, 40].flatMap((x) => [10, 20].map((y) => [x, y]));

describe("kmeans", () => {
  it("finds every group, whatever the seed", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const centres = kmeans(groupsAround(middles, 20, seed), 2, 8, seed);
      expect(listed(centres.map(Math.round), 2)).toEqual(middles);
    }
  });

  it("goes on until every centre is the mean of the points nearest to it", () => {
    const points = scattered(400, 3, 1);
    const centres = kmeans(points, 3, 12, 1, { rounds: 200 });
    const nearest = nearestCentres(points, 3, centres);
    for (let c = 0; c < 12; c++) {
      const own = listed(points.filter((_, at) => nearest[Math.floor(at / 3)] === c), 3);
      for (let d = 0; d < 3; d++) {
        expect(centres[c * 3 + d]).toBeCloseTo(own.reduce((sum, point) => sum + point[d], 0) / own.length, 5);
      }
    }
  });

  it("by cosine, ends with centres of length 1 that point the way their points do on average", () => {
    const { data } = vectorsOf(listed(scattered(400, 6, 2), 6));
    const centres = kmeans(data, 6, 10, 1, { rounds: 200, cosine: true });
    const nearest = nearestCentres(data, 6, centres, { cosine: true });
    for (let c = 0; c < 10; c++) {
      const own = listed(data.filter((_, at) => nearest[Math.floor(at / 6)] === c), 6);
      const sum = Array.from({ length: 6 }, (_, d) => own.reduce((total, point) => total + point[d], 0));
      for (let d = 0; d < 6; d++) expect(centres[c * 6 + d]).toBeCloseTo(sum[d] / Math.hypot(...sum), 5);
    }
  });

  it("by cosine, leaves a centre where it is when its points cancel each other out", () => {
    const [centre] = listed(kmeans(Float32Array.from([1, 0, -1, 0]), 2, 1, 1, { cosine: true }), 2);
    expect(Math.abs(centre[0])).toBe(1);
    expect(centre[1]).toBe(0);
  });

  it("makes every different point a centre when more centres are asked for than there are", () => {
    const different = [[0, 1], [0, 2], [3, 1], [5, 5], [7, 0]];
    const copies = Float32Array.from([...different, ...different, ...different].flat());
    for (let seed = 1; seed <= 20; seed++) expect(listed(kmeans(copies, 2, 8, seed), 2)).toEqual(different);
    expect(kmeans(new Float32Array(300).fill(0.1), 3, 4, 1)).toEqual(new Float32Array(3).fill(0.1));
    expect(kmeans(new Float32Array(0), 3, 4, 1)).toHaveLength(0);
  });

  it("starts a centre again that has lost all its points", () => {
    // From the starts 0, 10 and 14 the middle centre moves to 7.55. By then 5.1 is nearer to the first and 10 to the last.
    const points = Float32Array.from([0, ...Array<number>(10).fill(4.9), 5.1, 10, ...Array<number>(10).fill(12.1), 14]);
    for (let seed = 1; seed <= 3000; seed++) {
      const centres = kmeans(points, 1, 3, seed);
      expect(new Set(nearestCentres(points, 1, centres)).size).toBe(3);
    }
  });

  it("learns from points all over the list when there are more than it needs", () => {
    const centres = kmeans(groupsAround(middles, 1000, 3), 2, 8, 1);
    expect(listed(centres.map(Math.round), 2)).toEqual(middles);
  });

  it("gives the same centres for the same seed, others for another, and leaves the points as they are", () => {
    const points = scattered(500, 4, 3);
    const before = points.slice();
    expect(kmeans(points, 4, 9, 7)).toEqual(kmeans(points, 4, 9, 7));
    expect(kmeans(points, 4, 9, 7)).not.toEqual(kmeans(points, 4, 9, 8));
    expect(points).toEqual(before);
  });

  it("reports its progress up to 1, never goes back, and says so when it is done early", () => {
    const told: number[] = [];
    kmeans(scattered(500, 4, 4), 4, 9, 1, { rounds: 1000, onProgress: (done) => told.push(done) });
    expect(told.length).toBeGreaterThan(3);
    expect(told.length).toBeLessThan(1000);
    expect(told).toEqual([...told].sort((a, b) => a - b));
    expect(told.at(-1)).toBe(1);
  });
});

describe("nearestCentres", () => {
  it("finds the nearest by squared distance, for any number of centres", () => {
    const points = scattered(200, 5, 5);
    for (let k = 1; k <= 9; k++) {
      const centres = scattered(k, 5, 100 + k);
      const expected = rowsOf({ data: points, dim: 5, count: 200 }).map((point) => {
        const distances = Array.from({ length: k }, (_, c) => point.reduce((sum, x, d) => sum + (x - centres[c * 5 + d]) ** 2, 0));
        return distances.indexOf(Math.min(...distances));
      });
      expect(Array.from(nearestCentres(points, 5, centres))).toEqual(expected);
    }
  });

  it("finds the most similar by cosine", () => {
    const points = vectorsOf(listed(scattered(200, 5, 6), 5));
    const centres = vectorsOf(listed(scattered(7, 5, 7), 5));
    const expected = rowsOf(points).map((point) => {
      const similarities = rowsOf(centres).map((centre) => dot(point, 0, centre, 0, 5));
      return similarities.indexOf(Math.max(...similarities));
    });
    expect(Array.from(nearestCentres(points.data, 5, centres.data, { cosine: true }))).toEqual(expected);
  });

  it("takes the first of equal centres", () => {
    const centres = Float32Array.from([9, 9, 1, 2, 1, 2, 1, 2, 1, 2, 1, 2]);
    expect(Array.from(nearestCentres(Float32Array.from([1, 2, 8, 8]), 2, centres))).toEqual([1, 0]);
  });
});
