import { beforeAll, describe, expect, it, vi } from "vitest";
import { flat } from "@/lib/lab/flat";
import { hnsw } from "@/lib/lab/hnsw";
import type { Anatomy, BuiltIndex, SearchStep, Vectors } from "@/lib/lab/types";
import { dot, normalizeRows, rng, row } from "@/lib/lab/vectors";
import { recall, rowsOf } from "./collection";

// Every test here computes without a pause, so a time limit could not stop one that hangs. It could only fail one that is
// right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0, hookTimeout: 0 });

type Graph = Extract<Anatomy, { kind: "hnsw" }>;
type Layer = Extract<SearchStep, { type: "layer" }>;

const gaussian = (random: () => number) => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/**
 * Vectors in clusters, as passages on one subject are: those of a cluster differ from its centre in 24 directions of
 * their own, and a little in all others. The last `asked` stay out of the index, to be asked for. They are harder on a
 * graph than those of `collection`, over which even one with badly chosen links finds nine in ten.
 */
function clustered(count: number, dim: number, clusters: number, asked = 100): { vectors: Vectors; questions: Vectors } {
  const random = rng(5);
  const directions = 24;
  const shape = new Float32Array(clusters * (1 + directions) * dim).map(() => gaussian(random));
  normalizeRows(shape, dim);
  const all: Vectors = { data: new Float32Array((count + asked) * dim), dim, count: count + asked };
  for (let i = 0; i < all.count; i++) {
    const vector = row(all, i);
    const centre = Math.floor(random() * clusters) * (1 + directions);
    for (let j = 0; j <= directions; j++) {
      const amount = j === 0 ? 1 : gaussian(random) / Math.sqrt(directions);
      for (let d = 0; d < dim; d++) vector[d] += amount * shape[(centre + j) * dim + d];
    }
    for (let d = 0; d < dim; d++) vector[d] += (0.5 * gaussian(random)) / Math.sqrt(dim);
  }
  normalizeRows(all.data, dim);
  return {
    vectors: { data: all.data.subarray(0, count * dim), dim, count },
    questions: { data: all.data.subarray(count * dim), dim, count: asked },
  };
}

/** Vectors in the plane, at these angles in degrees. */
function atAngles(...degrees: number[]): Vectors {
  const data = Float32Array.from(degrees.flatMap((angle) => [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)]));
  return { data, dim: 2, count: degrees.length };
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function graphOf(index: BuiltIndex): Graph {
  const anatomy = index.anatomy();
  if (anatomy.kind !== "hnsw") throw new Error(`A graph was expected, not ${anatomy.kind}`);
  return anatomy;
}

/** links[layer][vector]: the ids that the vector is linked to on that layer. */
function linksOf({ M, levelOf, links0, upper }: Graph): number[][][] {
  const bottom = Array.from(levelOf, (_, node) => {
    const places = Array.from(links0.subarray(node * 2 * M, (node + 1) * 2 * M));
    const used = places.indexOf(-1);
    return used < 0 ? places : places.slice(0, used);
  });
  const above = upper.map((pairs) => {
    const links: number[][] = Array.from(levelOf, () => []);
    for (let i = 0; i < pairs.length; i += 2) links[pairs[i]].push(pairs[i + 1]);
    return links;
  });
  return [bottom, ...above];
}

/**
 * The module once more, with a `dot` that counts its calls. Every distance is computed with it, so the count shows how
 * much work was really done. Only for the tests that need it, because calls into a replaced module are slower.
 */
async function counting() {
  const work = { dots: 0 };
  vi.resetModules();
  vi.doMock("@/lib/lab/vectors", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/lab/vectors")>();
    return {
      ...real,
      dot(...numbers: Parameters<typeof dot>) {
        work.dots++;
        return real.dot(...numbers);
      },
    };
  });
  const { hnsw: counted } = await import("@/lib/lab/hnsw");
  return { counted, work };
}

/** What has to hold for every graph, whatever it was built from. */
function expectSound(graph: Graph): void {
  const { M, levels, levelOf, entry, links0 } = graph;
  const links = linksOf(graph);
  expect(links).toHaveLength(levels);
  expect(levelOf[entry]).toBe(levels - 1);
  expect(levelOf.every((level) => level < levels)).toBe(true);

  expect(links0).toHaveLength(levelOf.length * 2 * M);
  expect(links0.filter((id) => id >= 0)).toHaveLength(links[0].flat().length); // No link behind a free place.
  const wrong: { level: number; node: number; others: number[] }[] = [];
  links.forEach((onLayer, level) =>
    onLayer.forEach((others, node) => {
      const fits = others.length <= (level === 0 ? 2 * M : M);
      const distinct = new Set([node, ...others]).size === 1 + others.length; // None to itself, and none twice.
      const present = others.length === 0 || [node, ...others].every((id) => levelOf[id] >= level);
      if (!fits || !distinct || !present) wrong.push({ level, node, others });
    }),
  );
  expect(wrong).toEqual([]);

  const reached = new Set([entry]);
  for (const node of reached) for (const other of links[0][node]) reached.add(other);
  expect(reached.size).toBe(levelOf.length);
}

describe("hnsw", () => {
  const { vectors, questions: asked } = clustered(2000, 32, 10);
  const questions = rowsOf(asked);
  const { dim } = vectors;
  let index: BuiltIndex;
  let sparse: BuiltIndex;
  beforeAll(() => {
    index = hnsw.build(vectors, {}, 1);
    sparse = hnsw.build(vectors, { M: 4 }, 1);
  });

  describe("finding", () => {
    it("finds the 10 nearest with its defaults", () => {
      expect(recall(index, vectors, asked, 10)).toBeGreaterThanOrEqual(0.95);
    });

    it("finds them among vectors of 384 numbers too", () => {
      // Only a few, because long vectors take long. Measured apart from this test, recall is 0.999 with 3,000 of them.
      const long = clustered(500, 384, 3);
      expect(recall(hnsw.build(long.vectors, {}, 1), long.vectors, long.questions, 10)).toBeGreaterThanOrEqual(0.95);
    });

    it("finds more with more candidates, while searching and while building", () => {
      const [few, some, many] = [10, 30, 200].map((efSearch) => recall(sparse, vectors, asked, 10, { efSearch }));
      expect(some).toBeGreaterThan(few + 0.05);
      expect(many).toBeGreaterThan(some + 0.01);

      const hasty = hnsw.build(vectors, { M: 4, efConstruction: 10 }, 1);
      expect(some).toBeGreaterThan(recall(hasty, vectors, asked, 10, { efSearch: 30 }) + 0.02);
    });

    it("finds most with only 4 links for each vector, because they are well chosen", () => {
      // It is 0.95. If every vector were linked to those nearest to it, whatever their direction, it would be 0.78.
      expect(recall(sparse, vectors, asked, 10, { efSearch: 30 })).toBeGreaterThan(0.9);
    });

    it("compares a question with a small share of the vectors, and with few more when there are four times as many", () => {
      // A small graph shows this as well as a large one. Here it is 172 of the 5,000 on average and 209 at most (4%), and
      // 146 of the first 1,250. Measured apart from this test, with the defaults and 20,000 vectors of 32 numbers, it was
      // 1,018 on average and 1,264 at most (6%), with a recall of 0.996.
      const large = clustered(5000, 8, 50);
      const [quarter, all] = [1250, 5000].map((count) => {
        const part = { ...large.vectors, count };
        const built = hnsw.build(part, { M: 8, efConstruction: 40, efSearch: 20 }, 1);
        expect(recall(built, part, large.questions, 10)).toBeGreaterThanOrEqual(0.95);
        return rowsOf(large.questions).map((question) => built.search(question, 10).compared);
      });
      expect(Math.max(...all)).toBeLessThan(0.05 * 5000);
      expect(mean(all)).toBeLessThan(1.5 * mean(quarter));
    });

    it("never keeps fewer candidates than the results asked for", () => {
      expect(index.search(questions[0], 100, { efSearch: 1 }).hits).toHaveLength(100);
    });

    it("gives what the exact scan gives when asked for more than there is, copies in the same order", () => {
      const doubled = { data: vectors.data.slice(0, 500 * dim), dim, count: 500 };
      doubled.data.copyWithin(250 * dim, 0, 250 * dim);
      const all = hnsw.build(doubled, {}, 1).search(questions[0], 1000);
      expect(all.hits).toEqual(flat.build(doubled, {}, 1).search(questions[0], 1000).hits);
      expect(all.compared).toBe(500);
    });
  });

  describe("the graph", () => {
    it.each([
      [16, () => index],
      [4, () => sparse],
      [2, () => hnsw.build(vectors, { M: 2 }, 1)],
    ])("has no stray link and reaches every vector, with M %i", (M, built) => {
      const graph = graphOf(built());
      expect(graph.M).toBe(M);
      expectSound(graph);
    });

    it("has about one vector in M of each layer on the next", () => {
      for (const [built, M] of [[index, 16], [sparse, 4]] as const) {
        const { levelOf } = graphOf(built);
        for (const level of [1, 2]) {
          const expected = vectors.count / M ** level;
          const found = levelOf.filter((top) => top >= level).length;
          // They are drawn by chance, so within four standard deviations.
          expect(Math.abs(found - expected)).toBeLessThan(4 * Math.sqrt(expected));
        }
      }
    });

    it("links both ways while there is room", () => {
      const few = clustered(33, 16, 3).vectors;
      for (const onLayer of linksOf(graphOf(hnsw.build(few, {}, 1)))) {
        onLayer.forEach((others, node) => others.forEach((other) => expect(onLayer[other]).toContain(node)));
      }
    });

    it("leaves out a neighbour that is closer to one already chosen", () => {
      const [bottom] = linksOf(graphOf(hnsw.build(atAngles(20, 10, 0), {}, 1)));
      expect(bottom).toEqual([[1], [0, 2], [1]]);
    });

    it("prunes the same way, but never the link to a vector that hangs on it", () => {
      // The vector at 0 has 4 places, taken by those at 15, 8, 4.5 and 2.5 degrees when the one at -20 arrives.
      // The one at 2.5 covers its whole side. The one at 15 stays all the same: 0 was the nearest when it was added.
      const [bottom] = linksOf(graphOf(hnsw.build(atAngles(0, 15, 8, 4.5, 2.5, -20), { M: 2 }, 1)));
      expect(bottom[0]).toEqual([4, 1, 5]);
    });

    it("links a copy to one other copy and to neighbours on every side", () => {
      const [bottom] = linksOf(graphOf(hnsw.build(atAngles(0, 30, -30, 0, 0), {}, 1)));
      expect(bottom[3]).toEqual([0, 1, 2]);
      expect(bottom[4]).toEqual([0, 1, 2]);
    });

    it("stays whole when a third of the passages are the same", () => {
      const copies = { data: vectors.data.slice(0, 900 * dim), dim, count: 900 };
      for (let i = 0; i < 900; i += 3) copies.data.set(row(vectors, 7), i * dim);
      const built = hnsw.build(copies, {}, 1);
      expectSound(graphOf(built));
      // It finds all of them. If copies were linked like any other vector it would be 0.92, and 0.97 if one copy could take
      // the place of the neighbours on every side.
      expect(recall(built, copies, asked, 10)).toBeGreaterThanOrEqual(0.98);
    });

    it("works when all vectors are the same", () => {
      const same = { data: new Float32Array(400 * 8).map((_, i) => (i % 8 === 0 ? 1 : 0)), dim: 8, count: 400 };
      const built = hnsw.build(same, { M: 2 }, 1);
      expectSound(graphOf(built));
      expect(built.search(row(same, 0), 10).hits.map((hit) => hit.score)).toEqual(Array(10).fill(1));
    });

    it("works for no vector, one and two", () => {
      const question = row(atAngles(5), 0);
      expect(hnsw.build(atAngles(), {}, 1).search(question, 3)).toEqual({ hits: [], compared: 0, passages: 0 });

      const one = hnsw.build(atAngles(0), {}, 1);
      expect(one.search(question, 3)).toEqual({ hits: [{ id: 0, score: expect.closeTo(Math.cos((5 * Math.PI) / 180), 6) }], compared: 1, passages: 1 });
      expectSound(graphOf(one));

      const two = hnsw.build(atAngles(90, 0), {}, 1);
      expect(two.search(question, 3).hits.map((hit) => hit.id)).toEqual([1, 0]);
      expect(two.search(question, 1).hits.map((hit) => hit.id)).toEqual([1]);
      expect(linksOf(graphOf(two))[0]).toEqual([[1], [0]]);
    });
  });

  describe("showing its work", () => {
    it("counts every vector it computes a distance to, once", async () => {
      const { counted, work } = await counting();
      const built = counted.build({ ...vectors, count: 500 }, {}, 1);
      for (const question of questions) {
        work.dots = 0;
        const { compared, steps = [] } = built.search(question, 10, { explain: true });
        expect(compared).toBe(work.dots);
        const visited = steps.flatMap((step) => (step.type === "layer" ? step.visited : []));
        expect(visited).toHaveLength(compared);
        expect(new Set(visited).size).toBe(compared);
      }
    });

    it("tells the way it went, layer by layer", () => {
      const graph = graphOf(index);
      const links = linksOf(graph);
      expect(graph.levels).toBeGreaterThan(2);
      for (const question of questions.slice(0, 20)) {
        const { hits, steps = [] } = index.search(question, 10, { explain: true });
        const layers = steps.filter((step): step is Layer => step.type === "layer");
        expect(layers.map((layer) => layer.level)).toEqual(links.map((_, level) => level).reverse());
        expect(layers.map((layer) => layer.entered)).toEqual([graph.entry, ...layers.slice(0, -1).map((layer) => layer.left)]);
        expect(layers[0].visited[0]).toBe(graph.entry);
        expect(layers[layers.length - 1].left).toBe(hits[0].id);

        const closeness = (id: number) => dot(question, 0, vectors.data, id * dim, dim);
        const nearest = (ids: number[]) => ids.reduce((best, id) => (closeness(id) > closeness(best) ? id : best));
        const met = [graph.entry];
        for (const { level, entered, left, visited } of layers) {
          // Only a link of a vector met before leads to the next one.
          const linked = new Set([graph.entry, ...met.flatMap((id) => links[level][id])]);
          const strays: number[] = [];
          for (const id of visited) {
            if (!linked.has(id)) strays.push(id);
            links[level][id].forEach((other) => linked.add(other));
            met.push(id);
          }
          expect(strays).toEqual([]);
          // Above the bottom it goes to the nearest neighbour as long as that is nearer; at the bottom it looks further.
          let at = entered;
          for (let next = nearest([at, ...links[level][at]]); next !== at; next = nearest([at, ...links[level][at]])) at = next;
          if (level > 0) expect(left).toBe(at);
          else expect(left).toBe(nearest(met));
        }
      }
    });

    it("finds the same without telling, and then says nothing of steps", () => {
      const { steps, ...told } = index.search(questions[1], 10, { explain: true });
      expect(steps).toHaveLength(graphOf(index).levels);
      expect(index.search(questions[1], 10)).toStrictEqual(told);
    });

    it("reports progress while it builds", async () => {
      const { counted, work } = await counting();
      const reports: { done: number; dots: number }[] = [];
      counted.build({ ...vectors, count: 500 }, {}, 1, (done) => reports.push({ done, dots: work.dots }));
      const total = work.dots;
      expect(reports.map((report) => report.done)).toEqual(reports.map((report) => report.done).sort((a, b) => a - b));
      expect(reports[reports.length - 1]).toEqual({ done: 1, dots: total });
      const halfway = reports.find((report) => report.done >= 0.5);
      expect(halfway?.dots).toBeGreaterThan(0.2 * total);
      expect(halfway?.dots).toBeLessThan(0.8 * total);
    });

    it("counts the bytes of all its links", () => {
      const { links0, levelOf, M } = graphOf(index);
      const places = links0.length + M * levelOf.reduce((sum, level) => sum + level, 0);
      expect(index.bytes).toBeGreaterThanOrEqual(4 * places);
      expect(index.bytes).toBeLessThan(4 * places + 8 * vectors.count);
      expect(index.keepsVectors).toBe(true);
    });

    it("hands out copies: changing them does not change the index", () => {
      const before = index.search(questions[2], 10);
      const { links0, levelOf, upper } = graphOf(index);
      for (const part of [links0, levelOf, ...upper]) part.fill(0);
      expect(index.search(questions[2], 10)).toEqual(before);
      expect(graphOf(index).links0).not.toEqual(links0);
      expect(graphOf(index).levelOf).not.toEqual(levelOf);
    });
  });

  describe("its settings", () => {
    const small = { ...vectors, count: 300 };

    it("builds the same graph from the same seed, and another from another", () => {
      const [first, second, other] = [7, 7, 8].map((seed) => hnsw.build(small, {}, seed));
      expect(graphOf(second)).toEqual(graphOf(first));
      expect(second.search(questions[0], 10)).toEqual(first.search(questions[0], 10));
      expect(graphOf(other).levelOf).not.toEqual(graphOf(first).levelOf);
    });

    it("uses the default for a missing setting, and rounds the others and keeps them within their range", () => {
      const spec = Object.fromEntries(hnsw.params.map((param) => [param.key, param]));
      expect(Object.keys(spec)).toEqual(["M", "efConstruction", "efSearch"]);
      expect(hnsw.build(small, {}, 1).params).toEqual({ M: spec.M.default, efConstruction: spec.efConstruction.default });
      expect(hnsw.build(small, { M: 4.6, efConstruction: 30 }, 1).params).toEqual({ M: 5, efConstruction: 30 });
      expect(hnsw.build(small, { M: 1, efConstruction: 1e6 }, 1).params).toEqual({ M: spec.M.min, efConstruction: spec.efConstruction.max });
      expect(index.search(questions[0], 10)).toEqual(index.search(questions[0], 10, { efSearch: spec.efSearch.default }));
    });

    it("searches with the efSearch it was built with, unless a search brings its own", () => {
      const narrow = hnsw.build(small, { efSearch: 12 }, 1);
      const usual = hnsw.build(small, {}, 1);
      expect(narrow.search(questions[0], 10)).toEqual(usual.search(questions[0], 10, { efSearch: 12 }));
      expect(narrow.search(questions[0], 10, { efSearch: 64 })).toEqual(usual.search(questions[0], 10));
      expect(narrow.search(questions[0], 10).compared).toBeLessThan(usual.search(questions[0], 10).compared);
    });

    it("refuses a question of another length", () => {
      expect(() => index.search(questions[0].subarray(1), 10)).toThrow(RangeError);
    });

    it("leaves the vectors as they are", () => {
      // Vectors of its own: a build that writes into them has already changed the ones all tests share.
      const own = clustered(200, 16, 3);
      const before = own.vectors.data.slice();
      hnsw.build(own.vectors, {}, 1).search(row(own.questions, 0), 10);
      expect(own.vectors.data).toEqual(before);
    });
  });
});
