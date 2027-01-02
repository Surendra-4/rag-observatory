/**
 * What the Indexes room says about "Your own", the index someone puts together from parts: the stations, what can be
 * chosen at each of them, the check after them, the line FAISS has for it, and what a search does there.
 */

import type { Station } from "@/lib/lab/compose";
import type { Plan } from "@/lib/lab/parts";

/** What can be chosen at a station. "none": the choice that leaves the vectors as they are there. */
type Choice<At extends Station> = Exclude<Plan[At], null> | (null extends Plan[At] ? "none" : never);

/** The most characters of each text. */
export const STATION_LIMITS = { ask: 42, what: 130, part: 200 } as const;

/** The four stations. `ask` goes above the choice, `what` says what happens there. */
export const STATION_WORDS: Readonly<Record<Station, { ask: string; what: string }>> = {
  change: {
    ask: "What should happen to the vectors first?",
    what: "The vectors can be changed before anything else is done with them. Every question is then changed in the same way.",
  },
  sort: {
    ask: "How should they be sorted?",
    what: "The vectors can be sorted into cells, so that a search looks only into the nearest ones.",
  },
  keep: {
    ask: "What should be kept of each vector?",
    what: "Each vector can be replaced by a shorter form. A question is scored against what is kept.",
  },
  visit: {
    ask: "Which vectors should a search score?",
    what: "A search scores every vector that is left, or it follows links and scores those it meets.",
  },
};

/** What can be chosen at each station: what it does, and what that costs. */
export const PART_WORDS: { readonly [At in Station]: Readonly<Record<Choice<At>, string>> } = {
  change: {
    none: "They stay as the embedding model made them.",
    opq: "All vectors are rotated in the same way, so that a few numbers of each part hold most of the differences. Codes then lose less. It is made for “Compressed”, and learning the rotation takes long.",
    pca: "Each vector keeps only what it has along the directions in which the vectors differ most. The parts after this have less to read, but what is cut off is lost.",
  },
  sort: {
    none: "All vectors stay in one pile. A search goes through all of them, unless it follows a graph.",
    ivf: "Vectors that are alike share a cell, and a search looks only into the nearest cells. It misses what lies in the others.",
    ivfhnsw: "Like Clusters, but with many more cells and a graph that finds the nearest of them. It pays only with very many vectors, because so many cells take long to make.",
    imi: "Each half of a vector is sorted by itself, so a few centres make very many small cells. They are quickly made, but a search has to look into many of them.",
  },
  keep: {
    none: "The vectors stay whole. Nothing more is lost, and nothing is saved.",
    sq: "Every number is rounded to a few bits. With 8 of them a vector takes a quarter of its memory, and its scores are off by very little.",
    pq: "A vector is cut into parts, and of each part only the number of the closest typical one is kept. That takes very little memory, but scores are estimates, and the typical parts have to be learned.",
    lsh: "One bit is kept for each of many random planes: the side the vector lies on. There is nothing to learn and bits are quick to compare, but scores are rough.",
  },
  visit: {
    scan: "A search scores every vector there is, or all of those in the cells it picked.",
    graph: "Each vector is linked to others near it, and a search follows the links. It scores only a few vectors, but the links take memory, and a long time to build.",
  },
};

/** What the part a plan has at a station does, and what that costs. */
export function whatPartDoes(station: Station, part: Plan[Station]): string {
  const words: Readonly<Record<string, string>> = PART_WORDS[station];
  return words[part ?? "none"];
}

/** The check after the four stations. `notNeeded` is said where it has nothing to repair. */
export const CHECK_WORDS = {
  name: "Check the best again",
  what: "The best few are compared again with their full vectors. That puts most wrong estimates right, but the full vectors have to stay in memory.",
  notNeeded: "With these parts every score is exact already.",
} as const;

/** About the parts together. `exactScan` is said while no part is chosen. */
export const OWN_WORDS = {
  stations: "Every vector passes these stations when the index is built, and every question when it is searched.",
  exactScan: "With no part chosen, this is the exact scan. It is always there, so there is nothing to build.",
} as const;

/** The line for FAISS. `none` goes before the lab's reason where FAISS has no such index. */
export const FAISS_WORDS = {
  name: "As FAISS writes it",
  what: "From this line FAISS builds an index of the same design. What is not in it, such as “Cells searched”, is set afterwards.",
  none: "FAISS has no index like this one.",
} as const;

/** What single steps of a search are about, where they depend on the parts and not on the kind. */
export const SEARCH_WORDS = {
  turned: "The vectors were rotated when the index was built. Only a question rotated the same way can be compared with them.",
  shortened: "The vectors were rotated and cut short when the index was built. Only a question changed the same way can be compared with them.",
  centersByGraph: "The centres are linked like the vectors of a graph, so a search meets only some of them.",
  halfCenters: "Each half of the question is compared with the centres for that half. Every pair of centres is a cell.",
  everyVector: "Without cells or a graph, nothing is left out.",
  rounded: "Each score is worked out from the rounded numbers, so it is close, but not exact.",
  signatures: "The fewer bits differ, the smaller the angle between question and vector. That makes a rough estimate.",
  shorterVectors: "Each score is worked out from the numbers that were kept. What was cut off is missing from it, so it is an estimate.",
  bottomLayer: "On the bottom layer, which holds all vectors, follow the links of the best ones found so far.",
  ownLeaves: "At every plane the question goes to the side it lies on, until it is in a leaf.",
  leavesAcross: "A near vector can lie just across a plane. So the leaves behind the closest planes are opened too, until there are enough candidates.",
  inLeaves: "Only the vectors in the opened leaves are compared. One that is in none of them is missed.",
} as const;

/** The most characters of each text about the check, the parts together, the line for FAISS and the steps of a search. */
export const OWN_LIMITS = { name: 24, text: 150 } as const;
