import { describe, expect, it } from "vitest";
import { type Projection, placeOnMap, project2d } from "@/lib/lab/pca";
import { clusteredVectors } from "@/lib/lab/synthetic";
import type { Vectors } from "@/lib/lab/types";
import { dot, rng, row } from "@/lib/lab/vectors";

function stack(rows: ArrayLike<number>[]): Vectors {
  const dim = rows[0].length;
  const data = new Float32Array(rows.length * dim);
  for (const [i, values] of rows.entries()) data.set(values, i * dim);
  return { data, dim, count: rows.length };
}

/** Directions of length 1, each at right angles to all others, turned at random. */
function rightAngles(dim: number, howMany: number, seed: number): number[][] {
  const random = rng(seed);
  const directions: number[][] = [];
  while (directions.length < howMany) {
    const next = Array.from({ length: dim }, () => random() - 0.5);
    for (const other of directions) {
      const shared = next.reduce((sum, value, i) => sum + value * other[i], 0);
      for (let i = 0; i < dim; i++) next[i] -= shared * other[i];
    }
    const length = Math.hypot(...next);
    directions.push(next.map((value) => value / length));
  }
  return directions;
}

const point = ({ points }: Projection, i: number) => ({ x: points[2 * i], y: points[2 * i + 1] });

function apart(map: Projection, i: number, j: number): number {
  const [a, b] = [point(map, i), point(map, j)];
  return Math.hypot(a.x - b.x, a.y - b.y) * map.scale;
}

function expectSoundAxes({ axes: [x, y] }: Projection): void {
  expect(dot(x, 0, x, 0, x.length)).toBeCloseTo(1, 5);
  expect(dot(y, 0, y, 0, y.length)).toBeCloseTo(1, 5);
  expect(dot(x, 0, y, 0, x.length)).toBeCloseTo(0, 5);
}

describe("project2d", () => {
  it("finds the two directions the vectors differ most along, and how much of the difference each holds", () => {
    // Two points on either side of a centre along each of 12 directions: the variation along direction d is 2 * reach[d] ** 2.
    const reach = [0.2, 3, 0.5, 0.1, 0.4, 2, 0.3, 0.2, 1, 0.6, 0.1, 0.7];
    const directions = rightAngles(16, reach.length, 21);
    const centre = Array.from({ length: 16 }, (_, i) => i / 10);
    const rows = directions.flatMap((direction, d) => [1, -1].map((side) => direction.map((value, i) => centre[i] + side * reach[d] * value)));
    const map = project2d(stack(rows), 1);

    const all = reach.reduce((sum, value) => sum + value ** 2, 0);
    expect(map.explained[0]).toBeCloseTo(3 ** 2 / all, 5);
    expect(map.explained[1]).toBeCloseTo(2 ** 2 / all, 5);
    expect(Math.abs(dot(map.axes[0], 0, Float32Array.from(directions[1]), 0, 16))).toBeCloseTo(1, 5);
    expect(Math.abs(dot(map.axes[1], 0, Float32Array.from(directions[5]), 0, 16))).toBeCloseTo(1, 5);
    for (const [i, value] of centre.entries()) expect(map.mean[i]).toBeCloseTo(value, 5);
    expectSoundAxes(map);
  });

  it("keeps two groups that lie apart apart", () => {
    const map = project2d(clusteredVectors(400, 48, 2, 3, 0.4), 1);
    const [one, other] = [0, 1].map((group) => Array.from({ length: 200 }, (_, i) => point(map, 2 * i + group).x).sort((a, b) => a - b));
    const [left, right] = one[0] < other[0] ? [one, other] : [other, one];
    const gap = right[0] - left[199];
    expect(gap).toBeGreaterThan(left[199] - left[0]);
    expect(gap).toBeGreaterThan(right[199] - right[0]);
  });

  it("shows a flat picture as it is: turned at most, not stretched", () => {
    const [right, up] = rightAngles(20, 2, 5);
    const random = rng(6);
    const flat = Array.from({ length: 60 }, () => [random() * 4, random()]);
    const map = project2d(stack(flat.map(([x, y]) => right.map((value, i) => 0.3 + x * value + y * up[i]))), 1);
    for (let i = 1; i < flat.length; i++) {
      expect(apart(map, 0, i)).toBeCloseTo(Math.hypot(flat[0][0] - flat[i][0], flat[0][1] - flat[i][1]), 5);
    }
    expect(map.explained[0] + map.explained[1]).toBeCloseTo(1, 6);
    expect(map.explained[0]).toBeGreaterThan(map.explained[1]);
  });

  it("fills the map from -1 to 1 and never leaves it", () => {
    for (const seed of [1, 2, 3]) {
      const { points } = project2d(clusteredVectors(500, 24, 7, seed), seed);
      expect(points).toHaveLength(1000);
      expect(Math.max(...points.map(Math.abs))).toBe(1);
    }
  });

  it("draws the same map for the same seed, and for another seed the same map again, not a mirrored one", () => {
    const vectors = clusteredVectors(600, 32, 5, 9);
    const before = vectors.data.slice();
    const map = project2d(vectors, 4);
    expect(project2d(vectors, 4)).toEqual(map);
    expect(vectors.data).toEqual(before);
    for (const seed of [0, 1, 2, 3, 77]) {
      const again = project2d(vectors, seed);
      expect(Math.max(...again.points.map((value, i) => Math.abs(value - map.points[i]))), `seed ${seed}`).toBeLessThan(1e-3);
    }
  });

  it("puts the only vector in the middle", () => {
    const map = project2d(stack([[0.6, 0.8, 0]]), 1);
    expect(point(map, 0)).toEqual({ x: 0, y: 0 });
    expect(map.explained).toEqual([0, 0]);
    expectSoundAxes(map);
  });

  it("puts two vectors at the two ends of a line", () => {
    const map = project2d(stack([[1, 0, 0, 0], [0, 1, 0, 0]]), 1);
    expect(Math.abs(point(map, 0).x)).toBe(1);
    expect(point(map, 1).x).toBeCloseTo(-point(map, 0).x, 6);
    for (const i of [0, 1]) expect(point(map, i).y).toBeCloseTo(0, 6);
    expect(map.explained[0]).toBeCloseTo(1, 6);
    expect(map.explained[1]).toBeCloseTo(0, 6);
    expectSoundAxes(map);
  });

  it("puts three vectors at their true distances", () => {
    const vectors = stack([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 0.6, 0.8]]);
    const map = project2d(vectors, 1);
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) expect(apart(map, i, j)).toBeCloseTo(Math.SQRT2, 5);
    expect(map.explained[0] + map.explained[1]).toBeCloseTo(1, 6);
    expectSoundAxes(map);
  });

  it("keeps copies of one vector together in the middle, also when they differ by rounding", () => {
    const [one] = rightAngles(40, 1, 12);
    const copies = Array.from({ length: 30 }, () => one);
    const nearly = copies.map((values, n) => values.map((value, i) => value * (1 + ((n + i) % 3) * 6e-8)));
    for (const rows of [copies, nearly]) {
      const map = project2d(stack(rows), 1);
      expect(Math.max(...map.points.map(Math.abs))).toBeLessThan(1e-6);
      expect(map.explained).toEqual([0, 0]);
      expectSoundAxes(map);
      const question = placeOnMap(map, Float32Array.from(one, (value) => -value));
      expect(Number.isFinite(question.x) && Number.isFinite(question.y)).toBe(true);
    }
  });

  it("copes with no vectors, and with vectors of a single number", () => {
    const empty = project2d({ data: new Float32Array(0), dim: 3, count: 0 }, 1);
    expect(empty.points).toHaveLength(0);
    expect(empty.mean).toEqual(new Float32Array(3));
    expect([empty.scale, ...empty.explained]).toEqual([1, 0, 0]);

    const line = project2d(stack([[1], [-1], [0.5]]), 1);
    expect(line.explained).toEqual([1, 0]);
    expect([0, 1, 2].map((i) => point(line, i).y)).toEqual([0, 0, 0]);
  });

  it("draws a map of 100,000 vectors", () => {
    const vectors = clusteredVectors(100_000, 64, 2, 1, 0.4);
    const map = project2d(vectors, 1);
    const side = Math.sign(point(map, 0).x);
    let astray = 0;
    for (let i = 0; i < vectors.count; i++) if (Math.sign(point(map, i).x) !== (i % 2 === 0 ? side : -side)) astray++;
    expect(astray).toBe(0);
  });
});

describe("placeOnMap", () => {
  it("puts a stored vector back on its own point", () => {
    const vectors = clusteredVectors(300, 40, 4, 2);
    const map = project2d(vectors, 1);
    for (let i = 0; i < vectors.count; i++) {
      const { x, y } = placeOnMap(map, row(vectors, i));
      expect({ x: Math.fround(x), y: Math.fround(y) }).toEqual(point(map, i));
    }
  });

  it("puts a question among the vectors it is like, and one unlike all others off the map if that is where it lies", () => {
    const vectors = clusteredVectors(300, 40, 3, 2, 0.2);
    const map = project2d(vectors, 1);
    const question = placeOnMap(map, row(vectors, 4).map((value, i) => value + (i % 2 ? 0.01 : -0.01)));
    const near = Math.min(...[1, 4, 7].map((i) => Math.hypot(point(map, i).x - question.x, point(map, i).y - question.y)));
    const far = Math.min(...[0, 2, 3, 5].map((i) => Math.hypot(point(map, i).x - question.x, point(map, i).y - question.y)));
    expect(near).toBeLessThan(far);

    const line = project2d(stack([[1, 0], [-1, 0]]), 1);
    expect(Math.abs(placeOnMap(line, Float32Array.of(3, 0)).x)).toBeCloseTo(3, 6);
  });

  it("refuses a vector of another size", () => {
    const map = project2d(clusteredVectors(10, 8, 2, 1), 1);
    expect(() => placeOnMap(map, new Float32Array(7))).toThrow(RangeError);
  });
});
