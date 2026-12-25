/**
 * The graph index: every vector is linked to a few near ones, and a search follows the links towards the question.
 * The graph itself is in `parts/graph.ts`, because other indexes follow one too. This one scores the real vectors.
 */

import { BUILD_CANDIDATES, graph, LINKS, SEARCH_CANDIDATES } from "./parts/graph";
import type { BuiltIndex, Recipe, SearchStep } from "./types";
import { checkQuery, dot, setting } from "./vectors";

export const hnsw: Recipe = {
  kind: "hnsw",
  name: "Graph",
  params: [LINKS, BUILD_CANDIDATES, SEARCH_CANDIDATES],
  build(vectors, params, seed, onProgress): BuiltIndex {
    const { data, dim, count } = vectors;
    const M = setting(LINKS, params.M, vectors);
    const efConstruction = setting(BUILD_CANDIDATES, params.efConstruction, vectors);
    const usualSearch = setting(SEARCH_CANDIDATES, params.efSearch, vectors);
    const built = graph.build(vectors, { M, efConstruction }, seed, onProgress);
    return {
      kind: "hnsw",
      params: { M, efConstruction },
      count,
      dim,
      bytes: built.bytes,
      keepsVectors: true,

      search(query, k, opts = {}) {
        checkQuery(query, dim);
        const work = { compared: 0 };
        const steps: SearchStep[] | undefined = opts.explain ? [] : undefined;
        // Fewer than k candidates could not fill k results.
        const candidates = Math.max(k, setting(SEARCH_CANDIDATES, opts.efSearch ?? usualSearch, vectors));
        const found = built.search((id) => dot(query, 0, data, id * dim, dim), candidates, work, steps);
        return { hits: found.filter((_, rank) => rank < k), compared: work.compared, passages: work.compared, ...(steps && { steps }) };
      },

      anatomy: () => ({ kind: "hnsw", ...built.anatomy() }),
    };
  },
};
