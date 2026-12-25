/**
 * The graph: every vector is linked to a few near ones, and a search follows the links towards the question.
 *
 * This is HNSW as Malkov and Yashunin published it ("Efficient and robust approximate nearest neighbor search using
 * Hierarchical Navigable Small World graphs"), with one addition: no vector can be cut off (see `keeperOf`).
 *
 * Every vector is on the bottom layer, about one in M is also on the layer above it, one in M of those on the next,
 * and so on. A search starts at the top, where the few vectors are far apart and every step is a long one. It goes
 * down layer by layer, and looks around with care only at the bottom.
 *
 * The links always come from the vectors themselves, but a search may score them in any way: by their true similarity,
 * or by short codes, and then it needs no vector at all.
 */

import type { GraphMaker } from "../parts";
import type { Hit, ParamSpec, Vectors } from "../types";
import { aThirdOf, dot, rng, setting } from "../vectors";

export const LINKS: ParamSpec = {
  key: "M",
  label: "Links per passage",
  when: "build",
  min: 2,
  max: 64,
  step: 1,
  default: 16,
  // Among a few dozen passages 16 would link each with nearly all others, and a search would come past every one.
  suggest: (count) => Math.min(Math.max(Math.round(count / 3), 4), 16),
};
export const BUILD_CANDIDATES: ParamSpec = {
  key: "efConstruction",
  label: "Candidates while building",
  when: "build",
  min: 10,
  max: 500,
  step: 10,
  default: 100,
};
export const SEARCH_CANDIDATES: ParamSpec = {
  key: "efSearch",
  label: "Candidates while searching",
  when: "search",
  min: 1,
  max: 1000,
  step: 1,
  default: 64,
  suggest: (count) => Math.min(aThirdOf(count), 64),
};

/** From this score up, two vectors count as copies of each other. */
const SAME_PLACE = 0.9999;

type Graph = {
  M: number;
  /** For each vector, the highest layer it is on. */
  levelOf: Uint8Array;
  /**
   * Neighbour ids, -1 where a place is free: 2 * M places for each vector on the bottom layer, and after those
   * M places for each vector and layer above it.
   */
  links: Int32Array;
  /** Where in `links` each vector's places above the bottom layer start. */
  upperAt: Int32Array;
  /** The vector every search starts from, on the top layer; -1 while there is none. */
  entry: number;
};

const placesOn = (graph: Graph, level: number): number => (level === 0 ? 2 * graph.M : graph.M);
const firstPlace = (graph: Graph, node: number, level: number): number =>
  level === 0 ? node * 2 * graph.M : graph.upperAt[node] + (level - 1) * graph.M;
const topLevel = (graph: Graph): number => (graph.entry < 0 ? -1 : graph.levelOf[graph.entry]);

/** The nearest vectors found so far, nearest first. Each is open until the search has followed its links. */
class Candidates {
  readonly ids: Int32Array;
  readonly scores: Float64Array;
  size = 0;
  private readonly open: Uint8Array;
  private places: number;
  /** No candidate before this one is open. */
  private next = 0;

  constructor(capacity: number) {
    this.ids = new Int32Array(capacity);
    this.scores = new Float64Array(capacity);
    this.open = new Uint8Array(capacity);
    this.places = capacity;
  }

  clear(): void {
    this.size = 0;
    this.next = 0;
  }

  /** Open every candidate again, and hold at most `places` from now on. */
  reopen(places: number): void {
    this.places = places;
    this.next = 0;
    this.open.fill(1, 0, this.size);
  }

  /** Put a vector where it belongs. Once all places are taken it has to be nearer than the last one, which leaves. */
  offer(id: number, score: number): void {
    const { ids, scores, open } = this;
    let at = this.size;
    if (at < this.places) this.size++;
    else if (score > scores[at - 1]) at--;
    else return;
    // Equally near ones stand in the order of their ids, as in the results of every index.
    while (at > 0 && (scores[at - 1] < score || (scores[at - 1] === score && ids[at - 1] > id))) {
      ids[at] = ids[at - 1];
      scores[at] = scores[at - 1];
      open[at] = open[at - 1];
      at--;
    }
    ids[at] = id;
    scores[at] = score;
    open[at] = 1;
    if (at < this.next) this.next = at;
  }

  /** The nearest open candidate, which is then no longer open; -1 when there is none. */
  take(): number {
    while (this.next < this.size) {
      const at = this.next++;
      if (this.open[at] === 1) {
        this.open[at] = 0;
        return this.ids[at];
      }
    }
    return -1;
  }
}

/** Walks through a graph for one search at a time, from the entry point down. */
class Walker {
  /** How many vectors this search has scored. None is scored twice, whatever the number of layers. */
  compared = 0;
  private readonly scores: Float64Array;
  /** The walk that met each vector last. Walks are counted over all searches: 32 bits last for four billion. */
  private readonly metIn: Uint32Array;
  private walk = 0;
  private firstWalk = 0;
  private score: (id: number) => number = () => 0;
  private near = new Candidates(0);

  constructor(private readonly graph: Graph) {
    this.scores = new Float64Array(graph.levelOf.length);
    this.metIn = new Uint32Array(graph.levelOf.length);
  }

  /** Start a search for the vectors with the highest `score`: what it finds goes into `near`. */
  begin(score: (id: number) => number, near: Candidates): void {
    const { entry } = this.graph;
    this.score = score;
    this.near = near;
    this.firstWalk = this.walk + 1;
    this.compared = 1;
    this.scores[entry] = score(entry);
    near.clear();
    near.offer(entry, this.scores[entry]);
  }

  /**
   * Walk over one layer, starting from the candidates found so far: follow the links of the nearest one that is still
   * open, until none of the `places` nearest is. With one place this is the greedy descent. The vectors it scores are
   * added to `visited`, if given.
   */
  layer(level: number, places: number, visited?: number[]): void {
    const { graph, scores, metIn, score, near, firstWalk } = this;
    const { links } = graph;
    const perNode = placesOn(graph, level);
    const walk = ++this.walk;
    for (let i = 0; i < near.size; i++) metIn[near.ids[i]] = walk;
    near.reopen(places);
    for (let node = near.take(); node >= 0; node = near.take()) {
      const from = firstPlace(graph, node, level);
      for (let i = from; i < from + perNode && links[i] >= 0; i++) {
        const other = links[i];
        if (metIn[other] === walk) continue;
        if (metIn[other] < firstWalk) {
          scores[other] = score(other);
          this.compared++;
          visited?.push(other);
        }
        metIn[other] = walk;
        near.offer(other, scores[other]);
      }
    }
  }
}

/** A graph without links yet: draws the top layer of every vector, and lays out the places for its links. */
function drawLayers(count: number, M: number, random: () => number): Graph {
  const levelOf = new Uint8Array(count);
  const upperAt = new Int32Array(count);
  let places = count * 2 * M;
  for (let node = 0; node < count; node++) {
    // 1 - random() is never 0, so the logarithm is finite.
    levelOf[node] = Math.floor(-Math.log(1 - random()) / Math.log(M));
    upperAt[node] = places;
    places += levelOf[node] * M;
  }
  return { M, levelOf, links: new Int32Array(places).fill(-1), upperAt, entry: -1 };
}

/** Add the vectors one by one: search for each among those before it, and link it to the best of what that finds. */
function buildGraph(
  vectors: Vectors,
  M: number,
  efConstruction: number,
  random: () => number,
  onProgress?: (done: number) => void,
): Graph {
  const { data, dim, count } = vectors;
  const graph = drawLayers(count, M, random);
  const { levelOf, links } = graph;
  const walker = new Walker(graph);
  const near = new Candidates(efConstruction);
  const crowd = new Candidates(2 * M + 1);
  const chosen = new Int32Array(2 * M);

  /**
   * Pruning can take away the last link to a vector, and then no search finds it any more. So on the bottom layer every
   * vector has a keeper, the nearest one when it was added, and those two never drop their links to each other. However
   * the rest is pruned, these links connect all vectors.
   */
  const keeperOf = new Int32Array(count).fill(-1);

  /**
   * The nearest vector, or, when that one keeps M already, one of those it keeps: half of its places stay open to
   * choice. Which one is left to chance, so that a thousand copies of a passage hang together as a broad tree and not
   * as a long chain.
   */
  function findKeeper(nearest: number): number {
    let keeper = nearest;
    for (;;) {
      const from = firstPlace(graph, keeper, 0);
      const kept = links.subarray(from, from + 2 * M).filter((other) => other >= 0 && keeperOf[other] === keeper);
      if (kept.length < M) return keeper;
      keeper = kept[Math.floor(random() * kept.length)];
    }
  }

  const closeness = (a: number, b: number): number => dot(data, a * dim, data, b * dim, dim);

  /**
   * Whether a candidate is closer to one of the first `count` chosen than to the vector being linked, to which its
   * closeness is `score`.
   */
  function isCovered(candidate: number, score: number, count: number): boolean {
    for (let i = 0; i < count; i++) {
      const between = closeness(candidate, chosen[i]);
      if (between > score) return true;
      // A tie means that the chosen one is a copy of the vector being linked. It covers further copies, and nothing else.
      if (between === score && score > SAME_PLACE) return true;
    }
    return false;
  }

  /**
   * Choose at most `places` neighbours for a vector, nearest first, and leave out every candidate that one already
   * chosen covers: it can be reached through that one. So the links go in all directions, and not all to one crowd.
   * Fills `chosen` and returns how many there are.
   */
  function choose(node: number, level: number, candidates: Candidates, places: number): number {
    const isKept = (other: number) => level === 0 && (keeperOf[other] === node || keeperOf[node] === other);
    let free = places;
    for (let i = 0; i < candidates.size; i++) if (isKept(candidates.ids[i])) free--;
    let size = 0;
    for (let i = 0; i < candidates.size; i++) {
      const id = candidates.ids[i];
      if (isKept(id)) {
        chosen[size++] = id;
      } else if (free > 0 && !isCovered(id, candidates.scores[i], size)) {
        chosen[size++] = id;
        free--;
      }
    }
    return size;
  }

  /** Link one vector to another. If it has no place left, it chooses again among its links and the new one. */
  function addLink(node: number, other: number, level: number): void {
    const from = firstPlace(graph, node, level);
    const to = from + placesOn(graph, level);
    for (let i = from; i < to; i++) {
      if (links[i] < 0) {
        links[i] = other;
        return;
      }
    }
    crowd.clear();
    crowd.offer(other, closeness(node, other));
    for (let i = from; i < to; i++) crowd.offer(links[i], closeness(node, links[i]));
    const size = choose(node, level, crowd, to - from);
    links.fill(-1, from, to);
    links.set(chosen.subarray(0, size), from);
  }

  /** Link a new vector, both ways, to the best of the candidates found on this layer. */
  function connect(node: number, level: number): void {
    let size = choose(node, level, near, M);
    if (level === 0) {
      const keeper = findKeeper(near.ids[0]);
      keeperOf[node] = keeper;
      if (!chosen.subarray(0, size).includes(keeper)) chosen[size++] = keeper;
    }
    const from = firstPlace(graph, node, level);
    links.set(chosen.subarray(0, size), from);
    for (let i = from; i < from + size; i++) addLink(links[i], node, level);
  }

  const reportEvery = Math.ceil(count / 100);
  for (let node = 0; node < count; node++) {
    if (node % reportEvery === 0) onProgress?.(node / count);
    const top = topLevel(graph);
    if (top >= 0) {
      walker.begin((other) => closeness(node, other), near);
      for (let level = top; level > levelOf[node]; level--) walker.layer(level, 1);
      for (let level = Math.min(top, levelOf[node]); level >= 0; level--) {
        walker.layer(level, efConstruction);
        connect(node, level);
      }
    }
    if (levelOf[node] > top) graph.entry = node;
  }
  onProgress?.(1);
  return graph;
}

export const graph: GraphMaker = {
  id: "hnsw",
  name: "Graph",
  term: "HNSW",
  params: [LINKS, BUILD_CANDIDATES, SEARCH_CANDIDATES],
  factory: ({ M }) => `HNSW${M}`,
  build(vectors, settings, seed, onProgress) {
    const { count } = vectors;
    const M = setting(LINKS, settings.M, vectors);
    const efConstruction = setting(BUILD_CANDIDATES, settings.efConstruction, vectors);
    const built = buildGraph(vectors, M, efConstruction, rng(seed), onProgress);
    const { levelOf, links, upperAt, entry } = built;
    const top = topLevel(built);
    const walker = new Walker(built);
    return {
      // The links, and what it takes to find them: the top layer of each vector and where its places start.
      // The notes that a search takes while it runs are not part of the index.
      bytes: links.byteLength + levelOf.byteLength + upperAt.byteLength,

      search(score, ef, work, steps) {
        if (count === 0) return [];
        const places = Math.min(count, ef);
        const near = new Candidates(places);
        walker.begin(score, near);
        for (let level = top; level >= 0; level--) {
          const entered = near.ids[0];
          const visited = steps && (level === top ? [entered] : []);
          walker.layer(level, level > 0 ? 1 : places, visited);
          if (visited) steps.push({ type: "layer", level, entered, left: near.ids[0], visited });
        }
        work.compared += walker.compared;
        const found: Hit[] = [];
        for (let i = 0; i < near.size; i++) found.push({ id: near.ids[i], score: near.scores[i] });
        return found;
      },

      // Copies throughout, so that the receiver may keep, change or transfer them.
      anatomy() {
        const upper: Int32Array[] = [];
        for (let level = 1; level <= top; level++) {
          const pairs: number[] = [];
          for (let node = 0; node < count; node++) {
            if (levelOf[node] < level) continue;
            const from = firstPlace(built, node, level);
            for (let i = from; i < from + M && links[i] >= 0; i++) pairs.push(node, links[i]);
          }
          upper.push(Int32Array.from(pairs));
        }
        return { M, levels: top + 1, levelOf: levelOf.slice(), entry, links0: links.slice(0, count * 2 * M), upper };
      },
    };
  },
};
