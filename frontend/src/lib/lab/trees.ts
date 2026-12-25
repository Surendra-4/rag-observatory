/**
 * Trees (Annoy): a plane cuts the vectors in two, each part is cut in two again, and so on, until a part is small enough
 * to be a leaf. A plane lies in the middle between two centres found among a few vectors picked at random, so every tree
 * of the forest cuts differently: near vectors that one tree has parted can still share a leaf in another.
 *
 * A search goes down every tree, at each plane to the side the question is on, and compares the question with the vectors
 * in the leaf it ends in. Then it turns to the other sides of the planes it passed, the closest plane first, whichever
 * tree that is in, until it has collected enough candidates. It misses a near vector that is in none of the leaves it
 * opened.
 */

import type { Anatomy, BuiltIndex, ParamSpec, Recipe, SearchOptions, SearchResult, SearchStep, Vectors } from "./types";
import { TopK, checkQuery, dot, normalizeRows, rng, row, setting } from "./vectors";

const TREES: ParamSpec = {
  key: "n_trees",
  label: "Trees",
  when: "build",
  min: 1,
  max: 50,
  step: 1,
  default: 12,
  // One more whenever the number of vectors doubles.
  suggest: (count) => Math.max(Math.round(Math.log2(count)), 1),
};

const LEAF: ParamSpec = {
  key: "leaf_size",
  label: "Passages per leaf",
  when: "build",
  min: 10,
  max: 500,
  step: 1,
  default: 32,
  // Few vectors get smaller leaves, or there would hardly be a plane.
  suggest: (count) => Math.min(Math.max(Math.round(Math.sqrt(count)), 10), 32),
};

const CANDIDATES: ParamSpec = {
  key: "search_k",
  label: "Candidates collected",
  when: "search",
  min: 1,
  max: 100_000,
  step: 1,
  default: 600,
  // With so many, 94 to 99% of the true nearest ten were found: among 1,000 to 100,000 vectors of 128 and of 384 numbers, made up
  // as in the stress test, and among as many passages, asked with questions people typed. Twice as many vectors need 1.7 times as
  // many candidates. A forest with twice the trees needs a quarter fewer, and is twice as large. Of few vectors, two thirds leave
  // some leaves shut.
  suggest: (count, dim) => Math.min(Math.max(Math.min(10 * Math.round((count ** 0.8 * Math.sqrt(Math.max(dim, 128))) / 80), Math.ceil((2 * count) / 3)), 1), 100_000),
};

/** How many vectors are picked to place a plane by. Four times as many hardly made a search better. */
const PICKS = 50;

type LeafStep = Extract<SearchStep, { type: "leaf" }>;
type TreesAnatomy = Extract<Anatomy, { kind: "trees" }>;

/** What this recipe builds, said more exactly than the contract says it: its steps are leaves and its anatomy is a forest. */
type TreesIndex = Omit<BuiltIndex, "search" | "anatomy"> & {
  search(query: Float32Array, k: number, opts?: SearchOptions): Omit<SearchResult, "steps"> & { steps?: LeafStep[] };
  anatomy(): TreesAnatomy;
};

/**
 * All trees, one after another. A node is either a fork, known by its number, or a leaf, known by ~ its number, which is
 * below 0.
 */
type Forest = {
  /** The node at the top of each tree. */
  tops: Int32Array;
  /** For each fork the direction its plane faces: dim numbers of length 1. Every plane goes through the origin. */
  planes: Float32Array;
  /** The two nodes below each fork, the one on the side that its plane faces first. */
  sides: Int32Array;
  /** The vectors in every leaf, all of them once for each tree: leaf l holds members[starts[l] .. starts[l + 1]). */
  members: Int32Array;
  starts: Int32Array;
};

/** 1 minus the cosine between the vector at `at` and a centre: 0 for the same direction, 2 for the opposite one. */
function apart(data: Float32Array, at: number, centre: Float64Array): number {
  let product = 0;
  let square = 0;
  for (let i = 0; i < centre.length; i++) {
    product += data[at + i] * centre[i];
    square += centre[i] * centre[i];
  }
  return 1 - product / Math.sqrt(square);
}

/** Moves a centre to where it is the mean of `size` vectors, with the one at `at` as the last of them. */
function join(centre: Float64Array, size: number, data: Float32Array, at: number): void {
  for (let i = 0; i < centre.length; i++) centre[i] += (data[at + i] - centre[i]) / size;
}

/** Grows the trees one by one, each until no leaf holds more than `leafSize`. */
function grow(vectors: Vectors, howMany: number, leafSize: number, random: () => number, onProgress?: (done: number) => void): Forest {
  const { data, dim, count } = vectors;
  const members = new Int32Array(howMany * count);
  const starts: number[] = [];
  /** The tops of all trees, and after them the two sides of every fork. */
  const nodes: number[] = Array(howMany).fill(0);
  let planes = new Float32Array(64 * dim);
  let forks = 0;
  const one = new Float64Array(dim);
  const two = new Float64Array(dim);

  /**
   * Finds two centres in members[from .. to): each starts as a vector picked at random, and becomes the mean of all that
   * join it, out of `picks` more. When all in this part are copies of one vector, both are that vector.
   */
  function findCentres(from: number, to: number, picks: number): void {
    const pick = () => from + Math.floor(random() * (to - from));
    one.set(row(vectors, members[pick()]));
    let other = pick();
    // Two centres that start as copies could miss the few vectors that are not.
    for (let tried = 1; tried < to - from && row(vectors, members[other]).every((value, i) => value === one[i]); tried++) {
      other = other + 1 < to ? other + 1 : from;
    }
    two.set(row(vectors, members[other]));

    let [inOne, inTwo] = [1, 1];
    for (let i = 0; i < picks; i++) {
      const at = members[pick()] * dim;
      // The centre with more vectors counts as farther away, so that the plane will leave about as many on either side.
      if (inOne * apart(data, at, one) < inTwo * apart(data, at, two)) join(one, ++inOne, data, at);
      else join(two, ++inTwo, data, at);
    }
  }

  /**
   * Cuts members[from .. to) with a plane in the middle between two centres: moves those on the side of the first centre
   * to the front, and returns where the others start. Returns `to`, and keeps no plane, when no plane parts them.
   */
  function cut(from: number, to: number, picks = PICKS): number {
    findCentres(from, to, picks);
    const at = forks * dim;
    if (at === planes.length) {
      // A quarter more. With twice the room there would be three times the memory in use for a moment.
      const longer = new Float32Array(at + Math.ceil(forks / 4) * dim);
      longer.set(planes);
      planes = longer;
    }
    const plane = planes.subarray(at, at + dim);
    // A centre of zeros has no direction, so the other one alone then says which way the plane faces.
    const [lengthOne, lengthTwo] = [Math.hypot(...one) || 1, Math.hypot(...two) || 1];
    for (let i = 0; i < dim; i++) plane[i] = one[i] / lengthOne - two[i] / lengthTwo;
    normalizeRows(plane, dim);

    let split = from;
    for (let i = from; i < to; i++) {
      const id = members[i];
      if (dot(data, id * dim, plane, 0, dim) < 0) continue;
      members[i] = members[split];
      members[split++] = id;
    }
    if (split > from && split < to) {
      forks++;
      return split;
    }
    // Both centres can end up in one place. The vectors they start as do not, unless all are copies of one vector.
    return picks > 0 ? cut(from, to, 0) : to;
  }

  const todo: number[] = [];
  for (let tree = 0; tree < howMany; tree++) {
    let from = tree * count;
    for (let i = 0; i < count; i++) members[from + i] = i;
    // The first side of a fork comes before the second, so every part starts where the last leaf ended.
    todo.push(tree, from + count);
    while (todo.length > 0) {
      const [node, to] = todo.splice(-2);
      const split = to - from > leafSize ? cut(from, to) : to;
      if (split < to) {
        onProgress?.(from / members.length);
        nodes[node] = forks - 1;
        const sides = nodes.push(0, 0) - 2;
        todo.push(sides + 1, to, sides, split);
      } else {
        nodes[node] = ~starts.length;
        starts.push(from);
        from = to;
      }
    }
  }
  starts.push(members.length);
  onProgress?.(1);
  return {
    tops: Int32Array.from(nodes.slice(0, howMany)),
    planes: planes.slice(0, forks * dim),
    sides: Int32Array.from(nodes.slice(howMany)),
    members,
    starts: Int32Array.from(starts),
  };
}

/** The nodes a search has not gone to yet, the one with the least to cross first: a heap. */
class Waiting {
  private readonly nodes: Int32Array;
  private readonly crossings: Float64Array;
  private size = 0;

  constructor(capacity: number) {
    this.nodes = new Int32Array(capacity);
    this.crossings = new Float64Array(capacity);
  }

  clear(): void {
    this.size = 0;
  }

  add(node: number, crossing: number): void {
    const { nodes, crossings } = this;
    let at = this.size++;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (crossings[parent] <= crossing) break;
      nodes[at] = nodes[parent];
      crossings[at] = crossings[parent];
      at = parent;
    }
    nodes[at] = node;
    crossings[at] = crossing;
  }

  /** What there is to cross to get to the next node. */
  crossing(): number {
    return this.crossings[0];
  }

  /** Takes out the next node. */
  take(): number {
    const { nodes, crossings } = this;
    const next = nodes[0];
    const size = --this.size;
    const crossing = crossings[size];
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child + 1 < size && crossings[child + 1] < crossings[child]) child++;
      if (child >= size || crossings[child] >= crossing) break;
      nodes[at] = nodes[child];
      crossings[at] = crossings[child];
      at = child;
    }
    nodes[at] = nodes[size];
    crossings[at] = crossing;
    return next;
  }
}

/** Each tree gone through from the top, the first side of a fork before the second, which is how its leaves are numbered. */
function anatomyOf({ tops, sides, members, starts }: Forest, leafSize: number, count: number): TreesAnatomy {
  const trees = Array.from(tops, (top) => {
    const leafOf = new Int32Array(count);
    const leafSizes: number[] = [];
    let depth = 0;
    const todo = [top, 0];
    while (todo.length > 0) {
      const [node, above] = todo.splice(-2);
      if (node >= 0) {
        todo.push(sides[2 * node + 1], above + 1, sides[2 * node], above + 1);
      } else {
        const inside = members.subarray(starts[~node], starts[~node + 1]);
        for (const id of inside) leafOf[id] = leafSizes.length;
        leafSizes.push(inside.length);
        depth = Math.max(depth, above);
      }
    }
    return { leafOf, leafSizes: Int32Array.from(leafSizes), depth };
  });
  return { kind: "trees", leafSize, trees };
}

export const trees: Omit<Recipe, "build"> & { build(...input: Parameters<Recipe["build"]>): TreesIndex } = {
  kind: "trees",
  name: "Trees",
  params: [TREES, LEAF, CANDIDATES],
  build(vectors, params, seed, onProgress) {
    const { data, dim, count } = vectors;
    const howMany = setting(TREES, params.n_trees, vectors);
    const leafSize = setting(LEAF, params.leaf_size, vectors);
    const usualCandidates = setting(CANDIDATES, params.search_k, vectors);
    const forest = grow(vectors, howMany, leafSize, rng(seed), onProgress);
    const { tops, planes, sides, members, starts } = forest;
    /** The number of each tree's first leaf. */
    const firstLeaf = tops.map((_, tree) => starts.indexOf(tree * count));
    const waiting = new Waiting(tops.length + sides.length / 2);
    /** The search that met each vector last. Searches are counted: 32 bits last for four billion. */
    const metIn = new Uint32Array(count);
    let searches = 0;

    /**
     * Compares the question with those vectors of a leaf that this search has not met yet, and returns how many they are.
     * It is a function of its own for speed: written inside the loop over the leaves, the same code can take twice as long.
     */
    function collect(leaf: number, query: Float32Array, top: TopK): number {
      let met = 0;
      const to = starts[leaf + 1];
      for (let i = starts[leaf]; i < to; i++) {
        const id = members[i];
        if (metIn[id] === searches) continue;
        metIn[id] = searches;
        top.offer(id, dot(query, 0, data, id * dim, dim));
        met++;
      }
      return met;
    }

    return {
      kind: "trees",
      params: { n_trees: howMany, leaf_size: leafSize },
      count,
      dim,
      bytes: Object.values(forest).reduce((sum, part) => sum + part.byteLength, 0),
      keepsVectors: true,

      search(query, k, opts) {
        checkQuery(query, dim);
        // Fewer than k candidates could not fill k results.
        const wanted = Math.min(Math.max(k, setting(CANDIDATES, opts?.search_k ?? usualCandidates, vectors)), count);
        const top = new TopK(Math.min(k, count));
        const steps: LeafStep[] | undefined = opts?.explain ? [] : undefined;
        searches++;
        waiting.clear();
        for (const node of tops) waiting.add(node, 0);
        let collected = 0;
        let tested = 0;
        // Every tree holds all vectors, so as long as some are not collected there is a node to go to.
        while (collected < wanted) {
          const crossed = waiting.crossing();
          const before = tested;
          let node = waiting.take();
          while (node >= 0) {
            const off = dot(query, 0, planes, node * dim, dim);
            const side = off < 0 ? 1 : 0;
            waiting.add(sides[2 * node + 1 - side], Math.max(crossed, Math.abs(off)));
            node = sides[2 * node + side];
            tested++;
          }
          const leaf = ~node;
          collected += collect(leaf, query, top);
          if (steps) {
            const inside = Array.from(members.subarray(starts[leaf], starts[leaf + 1]));
            const tree = Math.floor(starts[leaf] / count);
            steps.push({ type: "leaf", tree, leaf: leaf - firstLeaf[tree], crossed, planes: tested - before, members: inside });
          }
        }
        return { hits: top.sorted(), compared: tested + collected, passages: collected, ...(steps && { steps }) };
      },
      anatomy: () => anatomyOf(forest, leafSize, count),
    };
  },
};
