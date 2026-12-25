/** Sorting into cells around centroids, as the index "Clusters" (`../ivf.ts`) does, as a part for a composed one. */

import { CELLS, PROBES, cellBytes, cellOfEach, nearestCells, sortIntoCells } from "../ivf";
import type { SortMaker } from "../parts";
import { setting } from "../vectors";

export const ivf: SortMaker = {
  id: "ivf",
  name: "Clusters",
  term: "IVF",
  params: [CELLS, PROBES],
  factory: ({ nlist }) => `IVF${nlist}`,
  train(vectors, settings, seed, onProgress) {
    const cells = sortIntoCells(vectors, setting(CELLS, settings.nlist, vectors), seed, onProgress);
    const { nlist, centroids, members, starts } = cells;
    const { dim } = vectors;
    return {
      cells: nlist,
      cellOf: cellOfEach(cells),
      members: (cell) => members.subarray(starts[cell], starts[cell + 1]),
      centre: (cell) => centroids.subarray(cell * dim, (cell + 1) * dim),
      nearest(query, { nprobe }, work) {
        work.compared += nlist;
        return nearestCells(cells, query, nprobe).map((cell) => cell.id);
      },
      bytes: cellBytes(cells),
    };
  },
};
