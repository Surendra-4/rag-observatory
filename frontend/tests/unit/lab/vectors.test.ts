import { describe, expect, it } from "vitest";
import type { Hit, ParamSpec } from "@/lib/lab/types";
import { TopK, dot, fromBase64, normalizeRows, rng, row, setting } from "@/lib/lab/vectors";

/** What TopK must keep, worked out the slow way. */
function bestOf(offered: Hit[], k: number): Hit[] {
  return [...offered].sort((a, b) => b.score - a.score || a.id - b.id).slice(0, k);
}

function keep(offered: Hit[], k: number): Hit[] {
  const top = new TopK(k);
  for (const { id, score } of offered) top.offer(id, score);
  return top.sorted();
}

function* everyOrder<T>(items: T[]): Generator<T[]> {
  if (items.length === 0) yield [];
  for (let i = 0; i < items.length; i++) {
    for (const rest of everyOrder(items.filter((_, j) => j !== i))) yield [items[i], ...rest];
  }
}

/** Base64 of little-endian float32 values, as the server sends them. */
function toBase64(values: ArrayLike<number>): string {
  const view = new DataView(new ArrayBuffer(values.length * 4));
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  let text = "";
  for (let i = 0; i < view.byteLength; i++) text += String.fromCharCode(view.getUint8(i));
  return btoa(text);
}

describe("a setting", () => {
  const spec: ParamSpec = { key: "nprobe", label: "Cells searched", when: "search", min: 1, max: 20, step: 1, default: 8, suggest: (count) => count / 10 };
  const vectors = { data: new Float32Array(0), dim: 4, count: 50 };

  it("is the one given, within its range, or the suggested one if none is", () => {
    expect([3.4, 0, 99, undefined].map((given) => setting(spec, given, vectors))).toEqual([3, 1, 20, 5]);
    expect(setting({ ...spec, suggest: undefined }, undefined, vectors)).toBe(8);
  });

  it("that is no number is refused by its name, and not replaced in silence", () => {
    for (const given of [NaN, Infinity, true]) expect(() => setting(spec, given, vectors)).toThrow(`Cells searched must be a number, not “${given}”.`);
  });
});

describe("TopK", () => {
  it("keeps the k best whatever the order of offering, the lower id first among equals", () => {
    const hits = [0.5, 0.9, 0.5, 0.1, 0.9, 0.5].map((score, id) => ({ id, score }));
    const orders = [...everyOrder(hits)];
    expect(orders).toHaveLength(720);
    for (let k = 0; k <= hits.length + 2; k++) {
      const wanted = bestOf(hits, k);
      const wrong = orders.filter((order) => JSON.stringify(keep(order, k)) !== JSON.stringify(wanted));
      expect(wrong, `k = ${k}`).toEqual([]);
    }
  });

  it("agrees with a full sort on thousands of offers with many equal scores", () => {
    const random = rng(7);
    const hits = Array.from({ length: 3000 }, (_, id) => ({ id, score: Math.floor(random() * 40) / 40 - 0.5 }));
    for (const k of [1, 2, 3, 10, 64, 1000, 2999, 3000, 5000]) expect(keep(hits, k), `k = ${k}`).toEqual(bestOf(hits, k));
  });

  it("reads a k that is not a whole number as the whole number below, and a negative one as 0", () => {
    const hits = [0.1, 0.4, 0.3, 0.2].map((score, id) => ({ id, score }));
    expect(keep(hits, 2.7)).toEqual(bestOf(hits, 2));
    expect(keep(hits, 0.5)).toEqual([]);
    expect(keep(hits, -3)).toEqual([]);
    expect(keep(hits, NaN)).toEqual([]);
  });

  it("never keeps a score that is not a number, wherever it comes in the order", () => {
    const hits = [0.5, NaN, 0.9, 0.1, 0.7].map((score, id) => ({ id, score }));
    const real = hits.filter(({ score }) => !Number.isNaN(score));
    for (const order of everyOrder(hits)) {
      for (const k of [1, 2, 3, 4, 5]) expect(keep(order, k)).toEqual(bestOf(real, k));
    }
  });
});

describe("rng", () => {
  /** How far the counts are from even, as the chi-squared statistic. */
  function unevenness(counts: number[]): number {
    const even = counts.reduce((sum, count) => sum + count, 0) / counts.length;
    return counts.reduce((sum, count) => sum + (count - even) ** 2 / even, 0);
  }

  it("repeats for a seed and differs between seeds", () => {
    const draw = (seed: number) => Array.from({ length: 1000 }, rng(seed));
    expect(draw(3)).toEqual(draw(3));
    expect(draw(3)).not.toEqual(draw(4));
  });

  it("gives the sequence it always gave, so that a saved benchmark can be run again", () => {
    const next = rng(1);
    expect([next(), next(), next()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
  });

  it("spreads its numbers evenly from 0 to 1, one by one and in pairs", () => {
    for (const seed of [0, 1, 2, 42, 4294967295]) {
      const next = rng(seed);
      const single = new Array<number>(100).fill(0);
      const pairs = new Array<number>(100).fill(0);
      let last = next();
      for (let i = 0; i < 100_000; i++) {
        const value = next();
        single[Math.floor(value * 100)]++;
        pairs[Math.floor(last * 10) * 10 + Math.floor(value * 10)]++;
        last = value;
      }
      // An even source stays below 148 in 999 of 1,000 tries (99 degrees of freedom).
      expect(unevenness(single), `seed ${seed}`).toBeLessThan(148);
      expect(unevenness(pairs), `seed ${seed}, pairs`).toBeLessThan(148);
      expect(single).toHaveLength(100);
    }
  });
});

describe("dot", () => {
  it("multiplies two stretches of numbers, wherever they start and however long they are", () => {
    const random = rng(11);
    const a = new Float32Array(1000).map(() => random() - 0.5);
    const b = new Float32Array(1000).map(() => random() - 0.5);
    for (const dim of [0, 1, 2, 3, 4, 5, 7, 8, 9, 48, 384]) {
      let sum = 0;
      for (let i = 0; i < dim; i++) sum += a[13 + i] * b[200 + i];
      expect(dot(a, 13, b, 200, dim), `${dim} numbers`).toBeCloseTo(sum, 12);
    }
  });
});

describe("row", () => {
  it("looks into the shared numbers without copying them", () => {
    const vectors = { data: Float32Array.of(1, 2, 3, 4, 5, 6), dim: 2, count: 3 };
    expect(row(vectors, 1)).toEqual(Float32Array.of(3, 4));
    row(vectors, 2)[0] = 9;
    expect(vectors.data[4]).toBe(9);
  });
});

describe("normalizeRows", () => {
  it("gives every row length 1 and keeps its direction", () => {
    const random = rng(5);
    const data = new Float32Array(50 * 384).map(() => (random() - 0.5) * 1000);
    const before = data.slice();
    normalizeRows(data, 384);
    for (let at = 0; at < data.length; at += 384) {
      expect(dot(data, at, data, at, 384)).toBeCloseTo(1, 6);
      const length = Math.sqrt(dot(before, at, before, at, 384));
      expect(dot(data, at, before, at, 384)).toBeCloseTo(length, 2);
    }
  });

  it("leaves a row of zeros alone, and the rows beside it right", () => {
    const data = Float32Array.of(3, 4, 0, 0, 0, -2);
    normalizeRows(data, 2);
    expect(data).toEqual(Float32Array.of(0.6, 0.8, 0, 0, 0, -1));
  });

  it("scales very small and very large numbers without losing them", () => {
    const data = Float32Array.of(3e-30, 4e-30, 3e30, 4e30);
    normalizeRows(data, 2);
    for (const [i, wanted] of [0.6, 0.8, 0.6, 0.8].entries()) expect(data[i]).toBeCloseTo(wanted, 6);
  });

  it("refuses numbers that do not fill whole rows", () => {
    expect(() => normalizeRows(new Float32Array(5), 2)).toThrow(RangeError);
    expect(() => normalizeRows(new Float32Array(4), 0)).toThrow(RangeError);
  });
});

describe("fromBase64", () => {
  it("reads what Python writes for a small float32 array", () => {
    // base64.b64encode(np.array([[1, 2], [3, -0.5]], dtype="<f4").tobytes())
    expect(fromBase64("AACAPwAAAEAAAEBAAAAAvw==", 2)).toEqual({ data: Float32Array.of(1, 2, 3, -0.5), dim: 2, count: 2 });
  });

  it("gives back every float32 value bit for bit", () => {
    const edges = [0, -0, 0.1, -1 / 3, 1.401298464324817e-45, 1.1754943508222875e-38, 3.4028234663852886e38, -3.4028234663852886e38];
    const random = rng(2);
    const values = Float32Array.from([...edges, ...Array.from({ length: 1000 * 8 }, () => random() * 2 - 1)]);
    const { data, dim, count } = fromBase64(toBase64(values), 8);
    expect([dim, count]).toEqual([8, 1001]);
    expect(new Uint32Array(data.buffer)).toEqual(new Uint32Array(values.buffer));
  });

  it("reads an empty library as no vectors", () => {
    expect(fromBase64("", 384)).toEqual({ data: new Float32Array(0), dim: 384, count: 0 });
    expect(fromBase64("", 0).count).toBe(0);
  });

  it("refuses data that does not hold whole vectors, such as a download that was cut off", () => {
    const whole = toBase64([1, 2, 3, 4, 5, 6]);
    expect(fromBase64(whole, 3).count).toBe(2);
    expect(() => fromBase64(whole, 4)).toThrow(RangeError);
    expect(() => fromBase64(whole, 0)).toThrow(RangeError);
    expect(() => fromBase64(whole.slice(0, 20), 3)).toThrow(RangeError);
  });
});
