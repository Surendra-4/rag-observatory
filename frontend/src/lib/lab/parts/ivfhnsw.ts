/**
 * Clusters via a graph (IVF-HNSW): the vectors are sorted into the same cells as in Clusters (`../ivf.ts`), but a
 * search finds the nearest cells another way. Instead of comparing the question with the centre of every cell, it
 * follows the links of a graph over the centres, and meets only some of them.
 *
 * With the settings suggested here it met 46 of 55 centres, 156 of 219, 442 of 894 and 1,155 of 4,096. So it saves a
 * little from about 50 cells on, and half of the comparisons or more where there are many hundreds.
 */

import { cellBytes, cellOfEach, sortIntoCells } from "../ivf";
import type { SortMaker } from "../parts";
import type { ParamSpec, Vectors } from "../types";
import { dot, row, setting } from "../vectors";
import { graph, LINKS, SEARCH_CANDIDATES } from "./graph";

/**
 * Four times the square root of the count, the fewest that FAISS's guide advises. Clusters starts from a quarter of
 * that, but here a search pays little for more cells.
 */
const suggestCells = (count: number) => Math.min(Math.max(Math.round(4 * Math.sqrt(count)), 1), 4096);
/** Half as many again as the square root of the cells, as in Clusters. */
const suggestProbes = (count: number) => Math.ceil(1.5 * Math.sqrt(suggestCells(count)));

const CELLS: ParamSpec = { key: "nlist", label: "Cells", when: "build", min: 1, max: 4096, step: 1, default: 219, suggest: suggestCells };
const PROBES: ParamSpec = { key: "nprobe", label: "Cells searched", when: "search", min: 1, max: 4096, step: 1, default: 23, suggest: suggestProbes };
const CELL_LINKS: ParamSpec = { ...LINKS, key: "quantizer_M", label: "Links per cell" };
const CELL_CANDIDATES: ParamSpec = {
  ...SEARCH_CANDIDATES,
  key: "quantizer_efSearch",
  label: "Candidate cells",
  default: 35,
  // Half as many again as it searches: then 99 of 100 of those are the ones that comparing with every centre gives.
  suggest: (count) => Math.ceil(1.5 * suggestProbes(count)),
};

export const ivfhnsw: SortMaker = {
  id: "ivfhnsw",
  name: "Clusters via a graph",
  term: "IVF-HNSW",
  params: [CELLS, PROBES, CELL_LINKS, CELL_CANDIDATES],
  factory: ({ nlist, quantizer_M }) => `IVF${nlist}_HNSW${quantizer_M}`,
  train(vectors, settings, seed, onProgress) {
    const cells = sortIntoCells(vectors, setting(CELLS, settings.nlist, vectors), seed, (done) => onProgress?.(done * 0.95));
    const { nlist, centroids, members, starts } = cells;
    const { dim } = vectors;
    const centres: Vectors = { data: centroids, dim, count: nlist };
    const links = graph.build(centres, { M: setting(CELL_LINKS, settings.quantizer_M, vectors) }, seed, (done) => onProgress?.(0.95 + done * 0.05));
    const usualProbes = setting(PROBES, settings.nprobe, vectors);
    const usualCandidates = setting(CELL_CANDIDATES, settings.quantizer_efSearch, vectors);
    return {
      cells: nlist,
      cellOf: cellOfEach(cells),
      members: (cell) => members.subarray(starts[cell], starts[cell + 1]),
      centre: (cell) => row(centres, cell),
      nearest(query, { nprobe = usualProbes, quantizer_efSearch: candidates = usualCandidates }, work) {
        const found = links.search((cell) => dot(query, 0, centroids, cell * dim, dim), Math.max(nprobe, candidates), work);
        return found.slice(0, nprobe).map((cell) => cell.id);
      },
      bytes: cellBytes(cells) + links.bytes,
    };
  },
};
