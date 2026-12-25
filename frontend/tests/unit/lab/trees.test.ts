import { describe, expect, it, vi } from "vitest";
import { clusteredVectors, queriesNear } from "@/lib/lab/synthetic";
import { trees } from "@/lib/lab/trees";
import type { SearchOptions } from "@/lib/lab/types";
import { dot, rng, row } from "@/lib/lab/vectors";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";

// Every test here computes without a pause, so a time limit could not stop one that hangs. It could only fail one that is
// right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0, hookTimeout: 0 });

type Index = ReturnType<typeof trees.build>;
type Collection = ReturnType<typeof collection>;

const large = collection(3000, 32, 40, 1);
const wide = collection(600, 384, 12, 2);

/** The share of the true nearest 10 that a forest finds, over all questions. */
function recall(index: Index, { stored, questions }: Collection, opts?: SearchOptions): number {
  let found = 0;
  for (const question of rowsOf(questions)) {
    const truth = new Set(exactHits(stored, question, 10).map((hit) => hit.id));
    found += index.search(question, 10, opts).hits.filter((hit) => truth.has(hit.id)).length;
  }
  return found / (10 * questions.count);
}

/** A search with its steps, which are always there when asked for. */
function explained(index: Index, question: Float32Array, opts?: SearchOptions) {
  const { steps = [], ...result } = index.search(question, 10, { ...opts, explain: true });
  return { ...result, steps };
}

/** How many different vectors were in the leaves of these steps. */
const collected = (steps: { members: number[] }[]) => new Set(steps.flatMap(({ members }) => members)).size;

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const isRising = (values: number[]) => values.every((value, i) => i === 0 || value > values[i - 1]);
const ascending = (values: number[]) => [...values].sort((a, b) => a - b);

/** Copies of each of a few vectors, all copies of the first one first. */
const copiesOf = (copies: number, ...rows: number[][]) => vectorsOf(rows.flatMap((numbers) => Array<number[]>(copies).fill(numbers)));

describe.each([
  ["3,000 vectors of 32 numbers", large],
  ["600 vectors of 384 numbers", wide],
])("a forest over %s", (_, vectors) => {
  const { stored, questions } = vectors;
  const index = trees.build(stored, {}, 1);

  it("finds at least nine in ten of the 10 nearest with the settings it starts with", () => {
    expect(recall(index, vectors)).toBeGreaterThanOrEqual(0.9);
  });

  it("finds more the more candidates it collects", () => {
    expect(isRising([10, 40, 100, 200].map((search_k) => recall(index, vectors, { search_k })))).toBe(true);
  });

  it("finds more the more trees there are, with as many candidates", () => {
    const shares = [1, 3, 12].map((n_trees) => recall(trees.build(stored, { n_trees }, 1), vectors, { search_k: 200 }));
    expect(isRising(shares)).toBe(true);
  });

  it("gives what the exact scan gives when it may collect them all, however few or many are asked for", () => {
    for (const question of rowsOf(questions).slice(0, 4)) {
      expect(index.search(question, 10, { search_k: 10_000 }).hits).toEqual(exactHits(stored, question, 10));
      expect(index.search(question, 1e12).hits).toEqual(exactHits(stored, question, stored.count));
    }
  });
});

// A forest over the largest size of the stress test takes a minute. What was found there is said beside the setting.
it("finds at least 95% with what is suggested among as many vectors as people have, made up as in the stress test", () => {
  const stored = clusteredVectors(8000, 128, 29, 1);
  const vectors = { stored, questions: queriesNear(stored, 50, 1) };
  expect(recall(trees.build(stored, {}, 1), vectors)).toBeGreaterThanOrEqual(0.95);
});

describe("trees", () => {
  const { stored, questions } = large;
  const index = trees.build(stored, {}, 1);
  const asked = rowsOf(questions).slice(0, 15);

  it("compares a question with a small share of 5,000 vectors", () => {
    const more = collection(5000, 16, 60, 3);
    const built = trees.build(more.stored, {}, 1);
    expect(recall(built, more)).toBeGreaterThanOrEqual(0.9);
    expect(mean(rowsOf(more.questions).map((question) => built.search(question, 10).compared))).toBeLessThan(5000 / 3);
  });

  describe("the forest", () => {
    it.each([10, 32, 150])("puts every vector into one leaf of every tree, and at most %i into a leaf", (leaf_size) => {
      const built = trees.build(stored, { n_trees: 4, leaf_size }, 1).anatomy();
      expect(built.leafSize).toBe(leaf_size);
      expect(built.trees).toHaveLength(4);
      for (const { leafOf, leafSizes } of built.trees) {
        const held = new Int32Array(leafSizes.length);
        for (const leaf of leafOf) held[leaf]++;
        expect(leafOf).toHaveLength(3000);
        expect(held).toEqual(leafSizes);
        expect(Math.min(...leafSizes)).toBeGreaterThan(0);
        expect(Math.max(...leafSizes)).toBeLessThanOrEqual(leaf_size);
      }
    });

    it("makes one leaf of vectors that just fit into it, and two when there is one more", () => {
      const leaves = (count: number) => trees.build({ ...stored, count }, { n_trees: 1, leaf_size: 40 }, 1).anatomy().trees[0].leafSizes.length;
      expect([leaves(40), leaves(41)]).toEqual([1, 2]);
    });

    it("cuts parts about in half, so that no leaf is far from the top", () => {
      for (const { leafSizes, depth } of index.anatomy().trees) {
        // With d planes on the longest way there are at most 2 ** d leaves.
        expect(depth).toBeGreaterThanOrEqual(Math.log2(leafSizes.length));
        expect(depth).toBeLessThan(1.8 * Math.log2(leafSizes.length));
      }
    });

    it("cuts every tree in another way", () => {
      const cuts = index.anatomy().trees.map(({ leafOf }) => leafOf.join());
      expect(new Set(cuts).size).toBe(cuts.length);
    });

    it("leads every stored vector to the leaf that holds it, in every tree", () => {
      const { trees: built } = index.anatomy();
      for (let id = 0; id < 3000; id += 125) {
        const own = explained(index, row(stored, id)).steps.filter(({ crossed }) => crossed === 0);
        expect(ascending(own.map(({ tree }) => tree))).toEqual(built.map((_, tree) => tree));
        for (const { tree, leaf, members } of own) {
          expect(leaf).toBe(built[tree].leafOf[id]);
          expect(members).toContain(id);
        }
      }
    });
  });

  describe("vectors that are the same", () => {
    it.each([
      ["copies of one", row(stored, 0)],
      ["vectors of zeros", new Float32Array(32)],
    ])("stay together in one leaf, however many they are, and all others are parted: %s", (_, copy) => {
      const copied = { ...stored, count: 1000, data: stored.data.slice(0, 1000 * 32) };
      for (let id = 0; id < 400; id++) copied.data.set(copy, id * 32);
      const built = trees.build(copied, { leaf_size: 10 }, 1);
      for (const { leafOf, leafSizes } of built.anatomy().trees) {
        const theirs = leafOf[0];
        expect(leafOf.slice(0, 400).every((leaf) => leaf === theirs)).toBe(true);
        expect(leafSizes[theirs]).toBe(400);
        expect(Math.max(...leafSizes.filter((_, leaf) => leaf !== theirs))).toBeLessThanOrEqual(10);
      }
      // Whoever comes to that leaf gets the first of them, as from every index.
      expect(built.search(row(copied, 5), 3).hits.map((hit) => hit.id)).toEqual([0, 1, 2]);
    });

    it("make one single leaf when there are no others", () => {
      const same = trees.build(copiesOf(300, [3, 4]), {}, 1);
      expect(same.anatomy().trees[0]).toEqual({ leafOf: new Int32Array(300), leafSizes: Int32Array.of(300), depth: 0 });
      const { hits, compared } = same.search(row(copiesOf(1, [3, 4]), 0), 5);
      expect(hits.map((hit) => hit.id)).toEqual([0, 1, 2, 3, 4]);
      expect(compared).toBe(300);
    });

    it("are parted from a few others that lie evenly around them", () => {
      // Both centres found among such vectors can end up in one place, and no plane lies between them then.
      const around = vectorsOf([...Array<number[]>(100).fill([1, 0]), [1, 0.1], [1, 0.1], [1, -0.1], [1, -0.1]]);
      const { trees: built } = trees.build(around, { n_trees: 50, leaf_size: 10 }, 1).anatomy();
      expect(built.map(({ leafOf, leafSizes }) => leafSizes[leafOf[0]])).toEqual(Array(50).fill(100));
    });

    it("are told apart from vectors a millionth away", () => {
      const nearly = copiesOf(300, Array.from(row(stored, 0)));
      const shift = rng(9);
      nearly.data.forEach((value, i) => (nearly.data[i] = value + (shift() - 0.5) * 1e-6));
      for (const { leafSizes } of trees.build(nearly, { leaf_size: 20 }, 1).anatomy().trees) {
        expect(Math.max(...leafSizes)).toBeLessThanOrEqual(20);
      }
    });

    it("or differ in a last digit only leave no leaf empty, and are all found", () => {
      const nearly = copiesOf(300, [3, 4]);
      for (let id = 0; id < 300; id += 3) nearly.data[2 * id] += 2 ** -24;
      const built = trees.build(nearly, {}, 1);
      for (const { leafSizes } of built.anatomy().trees) expect(Math.min(...leafSizes)).toBeGreaterThan(0);
      expect(built.search(row(nearly, 0), 300).hits).toEqual(exactHits(nearly, row(nearly, 0), 300));
    });
  });

  it("works with one vector, with two and with none", () => {
    const question = row(vectorsOf([[1, 2]]), 0);
    const none = trees.build({ data: new Float32Array(0), dim: 2, count: 0 }, {}, 1);
    expect(none.search(question, 3)).toEqual({ hits: [], compared: 0, passages: 0 });
    expect(none.anatomy().trees[0]).toEqual({ leafOf: new Int32Array(0), leafSizes: Int32Array.of(0), depth: 0 });
    for (const few of [vectorsOf([[3, 1]]), vectorsOf([[1, 0], [0, 1]])]) {
      expect(trees.build(few, {}, 1).search(question, 3)).toEqual({ hits: exactHits(few, question, 3), compared: few.count, passages: few.count });
    }
  });

  it("comes to an end when a vector is not made of numbers, and still finds the others", () => {
    const broken = { ...stored, count: 200, data: stored.data.slice(0, 200 * 32) };
    broken.data.fill(NaN, 7 * 32, 8 * 32);
    const built = trees.build(broken, {}, 1);
    for (const question of asked) expect(built.search(question, 10, { search_k: 200 }).hits).toEqual(exactHits(broken, question, 10));
  });

  describe("showing its work", () => {
    it("puts a plane in the middle of two groups and says how far the question is from it", () => {
      const built = trees.build(copiesOf(10, [1, 0], [0, 1]), { n_trees: 1, leaf_size: 10 }, 1);
      // The plane is at 45 degrees and the question at 63, on the side of the second group.
      const { steps, compared } = explained(built, row(vectorsOf([[1, 2]]), 0));
      const [near, far] = [steps[0], steps[1]].map(({ crossed, planes, members }) => ({ crossed, planes, members: ascending(members) }));
      expect(near).toEqual({ crossed: 0, planes: 1, members: Array.from({ length: 10 }, (_, i) => 10 + i) });
      expect(far).toEqual({ crossed: expect.closeTo(Math.sin(Math.atan(2) - Math.PI / 4), 6), planes: 0, members: Array.from({ length: 10 }, (_, i) => i) });
      expect(compared).toBe(1 + 20);
    });

    it("opens the leaf the question falls into in every tree, and then the ones with the least to cross", () => {
      const { trees: built } = index.anatomy();
      for (const question of asked) {
        const { steps, hits } = explained(index, question);
        const own = steps.slice(0, built.length);
        expect(ascending(own.map(({ tree }) => tree))).toEqual(built.map((_, tree) => tree));
        expect(own.every(({ crossed }) => crossed === 0)).toBe(true);
        const crossings = steps.map(({ crossed }) => crossed);
        expect(crossings).toEqual(ascending(crossings));
        expect(crossings[built.length]).toBeGreaterThan(0);
        // No leaf is opened twice, and what is found was in one of them.
        expect(new Set(steps.map(({ tree, leaf }) => `${tree}:${leaf}`)).size).toBe(steps.length);
        const seen = new Set(steps.flatMap(({ members }) => members));
        expect(hits.every(({ id }) => seen.has(id))).toBe(true);
      }
    });

    it("says which vectors were in a leaf, and none of them is closer to the question than the planes before it", () => {
      // Vectors of 3 numbers lie close together, so that some are right behind a plane, or behind two that meet.
      const dense = collection(2000, 3, 5, 4, 10);
      const built = trees.build(dense.stored, {}, 1);
      const { trees: shapes } = built.anatomy();
      for (const question of rowsOf(dense.questions)) {
        const away = rowsOf(dense.stored).map((vector) => Math.hypot(...question.map((value, i) => value - vector[i])));
        for (const { tree, leaf, crossed, members } of explained(built, question).steps) {
          expect(members).toHaveLength(shapes[tree].leafSizes[leaf]);
          expect(members.filter((id) => shapes[tree].leafOf[id] !== leaf)).toEqual([]);
          expect(members.filter((id) => away[id] < crossed - 1e-6)).toEqual([]);
        }
      }
    });

    it("counts the planes it tested and the vectors it scored, each vector once", async () => {
      const products = { made: 0 };
      vi.resetModules();
      vi.doMock("@/lib/lab/vectors", async (importOriginal) => ({
        ...(await importOriginal<typeof import("@/lib/lab/vectors")>()),
        dot(...input: Parameters<typeof dot>) {
          products.made++;
          return dot(...input);
        },
      }));
      const counting = (await import("@/lib/lab/trees")).trees.build(stored, {}, 1);
      vi.doUnmock("@/lib/lab/vectors");
      for (const question of asked) {
        products.made = 0;
        const { steps, compared } = explained(counting, question);
        expect(products.made).toBe(compared);
        expect(compared).toBe(collected(steps) + steps.reduce((sum, { planes }) => sum + planes, 0));
      }
    });

    it("tests every plane between the top of a tree and the leaf", () => {
      const { trees: built } = index.anatomy();
      const most = built.map(() => 0);
      for (const vector of rowsOf(stored)) for (const { tree, planes } of explained(index, vector, { search_k: 10 }).steps) most[tree] = Math.max(most[tree], planes);
      expect(most[0]).toBe(built[0].depth);
    });

    it("stops with the leaf that makes the candidates enough, and never collects fewer than it is asked to return", () => {
      const { steps } = explained(index, asked[1], { search_k: 1000 });
      for (const leaves of [2, 8, 25]) {
        const first = steps.slice(0, leaves);
        expect(explained(index, asked[1], { search_k: collected(first) }).steps).toEqual(first);
        expect(explained(index, asked[1], { search_k: collected(first) + 1 }).steps.length).toBeGreaterThan(leaves);
      }
      expect(index.search(asked[1], 500, { search_k: 10 }).hits).toHaveLength(500);
    });

    it("finds the same without telling, and then says nothing of steps", () => {
      const { steps, ...told } = index.search(asked[1], 10, { explain: true });
      expect(steps).toBeDefined();
      expect(index.search(asked[1], 10)).toStrictEqual(told);
    });

    it("reports progress while it builds, from 0 to 1 and never back", () => {
      const told: number[] = [];
      trees.build(stored, {}, 1, (done) => told.push(done));
      expect(told).toEqual(ascending(told));
      expect(told[0]).toBe(0);
      expect(told.at(-1)).toBe(1);
      expect(Math.max(...told.slice(1).map((done, i) => done - told[i]))).toBeLessThan(0.05);
    });

    it("states the size of all it keeps beside the vectors", () => {
      const { trees: built } = index.anatomy();
      const leaves = built.reduce((sum, { leafSizes }) => sum + leafSizes.length, 0);
      const forks = leaves - built.length;
      // 4 bytes each: for a tree its top and the numbers of all vectors, for a fork a plane as long as a vector and two sides,
      // for a leaf where it starts, and where the last one ends.
      expect(index.bytes).toBe(4 * (built.length * (1 + 3000) + forks * (32 + 2) + leaves + 1));
      expect(index.keepsVectors).toBe(true);
    });

    it("tells its steps and its anatomy in plain data, which a worker can send", () => {
      const told = [index.anatomy(), index.search(asked[0], 10, { explain: true })];
      expect(structuredClone(told)).toEqual(told);
    });

    it("hands out copies: changing them does not change the index", () => {
      const before = explained(index, asked[2]);
      for (const { leafOf, leafSizes } of index.anatomy().trees) [leafOf, leafSizes].forEach((part) => part.fill(0));
      before.steps.forEach(({ members }) => members.fill(0));
      expect(explained(index, asked[2]).hits).toEqual(before.hits);
      expect(index.anatomy().trees[0].leafOf.some((leaf) => leaf > 0)).toBe(true);
    });
  });

  describe("its settings", () => {
    const small = { ...stored, count: 400 };

    it("grows the same forest from the same seed, and another from another", () => {
      const [first, second, other] = [7, 7, 8].map((seed) => trees.build(small, {}, seed));
      expect(second.anatomy()).toEqual(first.anatomy());
      for (const question of asked) expect(explained(second, question)).toEqual(explained(first, question));
      expect(other.anatomy()).not.toEqual(first.anatomy());
    });

    it("adds trees without changing the ones there are", () => {
      const [few, more] = [3, 5].map((n_trees) => trees.build(small, { n_trees }, 1).anatomy().trees);
      expect(more.slice(0, 3)).toEqual(few);
    });

    it("rounds a setting and keeps it within its range, and takes the suggestion where there is none", () => {
      const suggested = trees.build(small, {}, 1);
      for (const spec of trees.params.filter(({ when }) => when === "build")) {
        const built = (given: number) => trees.build(small, { [spec.key]: given }, 1).params[spec.key];
        expect(suggested.params[spec.key]).toBe(spec.suggest?.(400, 32));
        expect([built(-5), built(spec.min + 3.6), built(1e9)]).toEqual([spec.min, spec.min + 4, spec.max]);
        expect(() => built(NaN)).toThrow(`${spec.label} must be a number, not “NaN”.`);
      }
    });

    it("suggests more trees and candidates for more vectors, always within the range and on a step", () => {
      for (const { key, min, max, step, suggest } of trees.params) {
        const suggested = [0, 1, 2, 7, 50, 812, 3000, 100_000, 1e9].map((count) => suggest?.(count, 384) ?? NaN);
        expect(suggested, key).toEqual(ascending(suggested));
        expect(suggested[0], key).toBe(min);
        expect(suggested[8], key).toBeLessThanOrEqual(max);
        for (const value of suggested) expect((value - min) % step, key).toBe(0);
      }
    });

    it("suggests the candidates that were measured to find enough, and no limit gets in their way", () => {
      const { max, suggest } = trees.params.find(({ key }) => key === "search_k")!;
      const [long, short] = [384, 128].map((dim) => [1000, 20_000, 50_000, 100_000].map((count) => suggest!(count, dim)));
      expect(long).toEqual([620, 6760, 14_070, 24_490]);
      expect(short).toEqual([360, 3900, 8120, 14_140]);
      expect(max).toBeGreaterThanOrEqual(100_000);
    });

    it("searches with the candidates it was built with, unless a search brings its own", () => {
      const narrow = trees.build(small, { search_k: 20 }, 1);
      const usual = trees.build(small, {}, 1);
      for (const question of asked) {
        expect(narrow.search(question, 10)).toEqual(usual.search(question, 10, { search_k: 20 }));
        expect(narrow.search(question, 10, { search_k: 100 })).toEqual(usual.search(question, 10, { search_k: 100 }));
        expect(narrow.search(question, 10).compared).toBeLessThan(usual.search(question, 10, { search_k: 100 }).compared);
      }
    });

    it("refuses a question that is not as long as the vectors", () => {
      expect(() => index.search(new Float32Array(33).fill(0.2), 10)).toThrow("a query of 33 numbers cannot be compared with vectors of 32");
    });

    it("leaves the vectors as they are", () => {
      const own = collection(200, 16, 3, 5, 1);
      const before = own.stored.data.slice();
      trees.build(own.stored, {}, 1).search(own.questions.data, 10);
      expect(own.stored.data).toEqual(before);
    });
  });
});
