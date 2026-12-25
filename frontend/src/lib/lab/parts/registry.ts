/** Every part a composed index can be made of, and the recipes made of them. */

import type { Parts } from "../compose";
import { composedRecipes } from "../custom";
import { graph } from "./graph";
import { imi } from "./imi";
import { ivf } from "./ivf";
import { ivfhnsw } from "./ivfhnsw";
import { lsh } from "./lsh";
import { opq } from "./opq";
import { pq } from "./pq";
import { pca } from "./reduce";
import { sq } from "./sq";

export const EVERY_PART: Parts = { opq, pca, ivf, ivfhnsw, imi, sq, pq, lsh, hnsw: graph };
export const COMPOSED = composedRecipes(EVERY_PART);
