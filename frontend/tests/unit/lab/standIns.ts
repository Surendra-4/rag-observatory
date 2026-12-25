/**
 * A part for every place in a composed index. Clusters and codes are the real ones. The others do something so simple
 * that a test can say beforehand what a search must find.
 */

import type { Parts } from "@/lib/lab/compose";
import type { ChangeMaker, GraphMaker, KeepMaker, SortMaker } from "@/lib/lab/parts";
import { ivf } from "@/lib/lab/parts/ivf";
import { pq } from "@/lib/lab/parts/pq";
import { PARTS } from "@/lib/lab/pq";
import type { ParamSpec } from "@/lib/lab/types";
import { TopK, dot } from "@/lib/lab/vectors";

const spec = (key: string, label: string, rest: Partial<ParamSpec> = {}): ParamSpec =>
  ({ key, label, when: "build", min: 1, max: 64, step: 1, default: 8, ...rest });

/** Turns every vector round, last number first. That is a rotation: all similarities stay as they are. */
const opq: ChangeMaker = {
  id: "opq", name: "Rotated", term: "OPQ",
  params: [PARTS, spec("opq_iters", "Rounds", { max: 20, default: 4 })],
  factory: ({ m }) => `OPQ${m}`,
  train({ dim }, _settings, _seed, onProgress) {
    onProgress?.(0.5);
    onProgress?.(1);
    return {
      dim,
      bytes: 4 * dim,
      apply(from, fromAt, to, toAt) {
        for (let i = 0; i < dim; i++) to[toAt + i] = from[fromAt + dim - 1 - i];
      },
    };
  },
};

/** Keeps the first numbers of every vector, half of them if not told how many, and drops the others. */
const pca: ChangeMaker = {
  id: "pca", name: "Fewer numbers", term: "PCA",
  params: [spec("pca_d", "Numbers kept", { max: 512, suggest: (_, dim) => dim / 2 })],
  factory: ({ pca_d }) => `PCA${pca_d}`,
  dimAfter: ({ pca_d }, dim) => Math.min(pca_d, dim),
  train({ dim: before }, { pca_d }) {
    const dim = Math.min(pca_d, before);
    return { dim, bytes: 100, apply: (from, fromAt, to, toAt) => to.set(from.subarray(fromAt, fromAt + dim), toAt) };
  },
};

const ivfhnsw: SortMaker = {
  ...ivf,
  id: "ivfhnsw", name: "Clusters via a graph", term: "IVF-HNSW",
  params: [
    spec("nlist", "Cells", { max: 4096, suggest: (count) => Math.round(4 * Math.sqrt(count)) }), spec("nprobe", "Cells searched", { when: "search", max: 4096 }),
    spec("quantizer_M", "Links per cell"), spec("quantizer_efSearch", "Candidate cells", { when: "search" }),
  ],
  factory: ({ nlist, quantizer_M }) => `IVF${nlist}_HNSW${quantizer_M}`,
};

/** Two cells: vectors whose first number is positive, and the others. */
const imi: SortMaker = {
  id: "imi", name: "Two-part clusters", term: "IMI",
  params: [spec("imi_bits", "Bits per half", { max: 8, default: 5 }), spec("nprobe", "Cells searched", { when: "search", max: 4 ** 8, default: 200 })],
  factory: ({ imi_bits }) => `IMI2x${imi_bits}`,
  train({ data, dim, count }) {
    const cellOf = Int32Array.from({ length: count }, (_, i) => (data[i * dim] > 0 ? 0 : 1));
    const members = [0, 1].map((cell) => Int32Array.from(cellOf.keys()).filter((i) => cellOf[i] === cell));
    const centres = [0.2, -0.2].map((first) => Float32Array.of(first, ...new Float32Array(dim - 1)));
    return {
      cells: 2,
      cellOf,
      members: (cell) => members[cell],
      centre: (cell) => centres[cell],
      nearest(query, { nprobe }, work) {
        work.compared += 2;
        return (query[0] > 0 ? [0, 1] : [1, 0]).slice(0, nprobe);
      },
      bytes: 4 * count,
    };
  },
};

/** Rounds every number to whole steps. */
const sq: KeepMaker = {
  id: "sq", name: "Rounded", term: "SQ",
  params: [spec("sq_bits", "Bits per number", { min: 4, max: 8, step: 2, default: 4 })],
  factory: ({ sq_bits }) => `SQ${sq_bits}`,
  train({ data, dim }, { sq_bits }) {
    const steps = 2 ** (sq_bits - 1) - 1;
    const rounded = Float32Array.from(data, (number) => Math.round(number * steps) / steps);
    return { bytes: data.length, scorer: (query) => (id) => dot(query, 0, rounded, id * dim, dim) };
  },
};

/** Keeps the sign of every number, and counts how many are the same. */
const lsh: KeepMaker = {
  id: "lsh", name: "Signatures", term: "LSH",
  params: [spec("lsh_bits", "Bits per passage", { min: 32, max: 512, step: 32, default: 256 })],
  factory: ({ lsh_bits }) => `LSH${lsh_bits}r`,
  train({ data, dim, count }) {
    const positive = Array.from(data, (number) => number > 0);
    return {
      bytes: (count * dim) / 8,
      scorer: (query) => (id) => query.reduce((same, number, d) => same + (number > 0 === positive[id * dim + d] ? 1 : 0), 0),
    };
  },
};

/** A graph in which everything is linked with everything: it scores every vector, and so it misses none. */
const hnsw: GraphMaker = {
  id: "hnsw", name: "Graph", term: "HNSW",
  params: [spec("M", "Links per passage"), spec("efConstruction", "Candidates while building"), spec("efSearch", "Candidates while searching", { when: "search", max: 1000 })],
  factory: ({ M }) => `HNSW${M}`,
  build({ count }, { M }) {
    const all = Array.from({ length: count }, (_, id) => id);
    return {
      bytes: 8 * count,
      search(score, ef, work, steps) {
        const top = new TopK(Math.min(ef, count));
        for (const id of all) top.offer(id, score(id));
        work.compared += count;
        steps?.push({ type: "layer", level: 0, entered: 0, left: top.sorted()[0].id, visited: all });
        return top.sorted();
      },
      anatomy: () => ({ M, levels: 1, levelOf: new Uint8Array(count), entry: 0, links0: new Int32Array(count).fill(-1), upper: [] }),
    };
  },
};

export const standIns: Parts = { opq, pca, ivf, ivfhnsw, imi, sq, pq, lsh, hnsw };
