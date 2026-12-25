/**
 * What the Indexes room says about each index, about its settings and about what is measured. What was found "in our
 * test" is in `measured.ts`.
 */

import type { FamilyId } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { formatShare } from "@/lib/utils/format";
import { MEASURED } from "./measured";

/** What an index is judged by. Every index and every setting has something to say about all four. */
export type Aspect = "accuracy" | "speed" | "build" | "memory";

export const ASPECTS: Readonly<Record<Aspect, string>> = {
  accuracy: "Accuracy",
  speed: "Speed",
  build: "Build time",
  memory: "Memory",
};

type IndexText = {
  /** The plain name. */
  name: string;
  /** The usual name. */
  term: string;
  /** Where the usual name comes from. */
  origin: string;
  /** The idea in one sentence. */
  idea: string;
  /** How a search goes, in order. */
  search: readonly string[];
  /** What it saves and what that costs. */
  trade: Readonly<Record<Aspect, string>>;
  /** When it is the right choice. */
  choose: string;
};

/** The most characters of each text: of every one of them where a field holds several. */
export const INDEX_LIMITS = { name: 31, term: 13, origin: 110, idea: 100, search: 140, trade: 170, choose: 170 } as const;

export const INDEXES: Readonly<Record<IndexKind, IndexText>> = {
  flat: {
    name: "Exact scan",
    term: "Flat",
    origin: "Flat is what FAISS calls keeping the vectors one after another, unchanged.",
    idea: "Compares the question with every vector (brute force), so it never misses one.",
    search: [
      "Work out how similar the question is to the first vector.",
      "Do the same for every other vector.",
      "Return the k most similar, where k is how many you asked for.",
    ],
    trade: {
      accuracy: "Always finds the true nearest. The other indexes are measured against it.",
      speed: "The work grows with the vectors: ten times as many mean ten times the comparisons.",
      build: "Nothing to build.",
      memory: "Nothing beside the vectors. One vector of 384 numbers takes 1,536 bytes.",
    },
    choose: `When nothing may be missed, or when there is not much to search. ${MEASURED.scanOfMany}`,
  },
  ivf: {
    name: "Clusters",
    term: "IVF",
    origin: "IVF is short for inverted file: for each cell, a list of the vectors in it.",
    idea: "Sorts the vectors into groups, called cells, and searches only the cells nearest to the question.",
    search: [
      "Compare the question with the center of every cell.",
      "Pick the cells with the nearest centers, as many as “Cells searched” says.",
      "Compare the question with every vector in those cells.",
      "Return the k most similar.",
    ],
    trade: {
      accuracy: `Misses what lies in the cells it skips. ${MEASURED.clustersFound}`,
      speed: `Compares fewer vectors. ${MEASURED.clustersCompared}`,
      build: "Quick: it finds the centers, then puts each vector in a cell.",
      memory: "Little: the centers, and one number for each vector.",
    },
    choose: "When there are too many vectors for an exact scan, the index has to be built quickly, and a few misses are acceptable.",
  },
  hnsw: {
    name: "Graph",
    term: "HNSW",
    origin: "HNSW is short for hierarchical navigable small world, the name in the 2016 paper that introduced it.",
    idea: "Links each vector to others near it, and follows the links toward the question.",
    search: [
      "Start at one fixed vector on the top layer, which holds only a few of the vectors.",
      "Move to the linked vector nearest to the question, again and again, until no link leads nearer.",
      "Go down one layer, where there are more vectors, and do the same.",
      "On the bottom layer, which holds all vectors, follow the links of the best ones found so far. Return the k most similar.",
    ],
    trade: {
      accuracy: "Finds nearly all of the nearest when it keeps enough candidates. It misses a vector that none of the links it followed leads to.",
      speed: `Few comparisons, and their number grows slowly. ${MEASURED.graphCompared}`,
      build: `Slow, because every vector first looks for its neighbors. ${MEASURED.graphBuild}`,
      memory: "The links come on top of the vectors: about 140 bytes for each vector when M is 16.",
    },
    choose: "When searches have to be fast and find nearly everything, and there is room for the links and time to build.",
  },
  pq: {
    name: "Compressed",
    term: "PQ",
    origin: "PQ is short for product quantization: rounding each part of a vector to one of a few allowed values.",
    idea: "Stores each vector as a short code: for each part of it, the number of the closest typical part.",
    search: [
      "Cut the question’s vector into parts, as was done with the stored ones.",
      "Compare each part with every typical part in its list, the codebook, and note the results.",
      "Score each vector by adding up the results its code points to.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: `Scores are estimates, so near vectors can swap places. ${MEASURED.compressedFound}`,
      speed: "Reads every code, but adds up only one number for each part. An exact scan multiplies every number of a vector.",
      build: "Slower than Clusters, because it learns a codebook for every part.",
      memory: "With 48 parts of 8 bits, 384 numbers take 48 bytes instead of 1,536. The codebooks add 0.4 MB. Re-checking needs the full vectors too, so then nothing is saved.",
    },
    choose: "When the vectors take more memory than you have, and estimated scores are good enough.",
  },
  ivfpq: {
    name: "Clusters + compressed",
    term: "IVF-PQ",
    origin: "IVF-PQ is an inverted file (IVF) that holds codes from product quantization (PQ).",
    idea: "Sorts the vectors into cells and stores a short code in place of each vector.",
    search: [
      "Compare the question with the center of every cell and pick the nearest cells.",
      "Compare each part of the question with every typical part in its codebook, and note the results.",
      "Score the vectors in those cells: the result for the center, plus the results their codes point to.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: "Loses twice: what lies in the cells it skips, and what the estimated scores get wrong. Searching more cells repairs only the first.",
      speed: "Few comparisons, and each is a short sum.",
      build: "Two builds, one after the other: first the cells, then the codebooks.",
      memory: "As much as Compressed, plus the centers of the cells and one number for each vector.",
    },
    choose: "When there are too many vectors to keep in full and too many codes to read them all. For a few thousand passages it has little to offer.",
  },
  trees: {
    name: "Trees",
    term: "Annoy",
    origin: "Annoy, “Approximate Nearest Neighbors Oh Yeah”, is a library from Spotify that searches in this way.",
    idea: "Cuts the vectors in two again and again, in several trees, and searches the leaves near a question.",
    search: [
      "Go down every tree: at each plane, to the side the question lies on, until it is in a leaf.",
      "Compare the question with the vectors in those leaves.",
      "Open the leaves behind the planes it came closest to, until as many vectors are compared as “Candidates collected” says.",
      "Return the k most similar.",
    ],
    trade: {
      accuracy: `Misses what lies in none of the leaves it opens. ${MEASURED.treesFound}`,
      speed: `Compares the question with the planes on its way, too. ${MEASURED.treesCompared}`,
      build: "Quick: each plane is placed by looking at a few vectors picked at random.",
      memory: `Much: a plane is as long as a vector, and each tree has its own. ${MEASURED.treesKept}`,
    },
    choose: "When many programs have to share one index file, which Annoy is good at. In the lab, Clusters finds about as much with far less memory.",
  },
  imi: {
    name: "Two-part clusters",
    term: "IMI",
    origin: "IMI is short for inverted multi-index: an inverted file over pairs of centers.",
    idea: "Cuts every vector in two halves and sorts each half by itself, so a few centers make many cells.",
    search: [
      "Cut the question in two halves, and compare each with the centers for that half.",
      "Every pair of centers is a cell. Take the nearest pairs first, and pass over those with no vectors in them.",
      "Compare the question with every vector in as many cells as “Cells searched” says.",
      "Return the k most similar.",
    ],
    trade: {
      accuracy: `Misses what lies in the cells it skips. ${MEASURED.twoPartFound}`,
      speed: `Few centers to compare, but many small cells to look into. ${MEASURED.twoPartCompared}`,
      build: "About as quick as Clusters: there are two small sets of centers to find.",
      memory: "Little: the centers of both halves, one number for each cell and one for each vector.",
    },
    choose: "When there are so many vectors that Clusters would need a great many centers. For a few thousand passages it finds no more than Clusters for the same work.",
  },
  ivfhnsw: {
    name: "Clusters via a graph",
    term: "IVF-HNSW",
    origin: "IVF-HNSW is an inverted file whose centers are searched with an HNSW graph.",
    idea: "Sorts the vectors into many cells, and finds the nearest ones with a graph over their centers.",
    search: [
      "Follow the links between the centers toward the question, as Graph does with vectors.",
      "Pick the cells of the nearest centers it met, as many as “Cells searched” says.",
      "Compare the question with every vector in those cells.",
      "Return the k most similar.",
    ],
    trade: {
      accuracy: `Misses what lies in the cells it skips, and now and then a near cell. ${MEASURED.centersByGraphFound}`,
      speed: `Meets only some of the centers, and its cells are small. ${MEASURED.centersByGraphCompared}`,
      build: `Slow: there are four times as many centers to find as for Clusters. ${MEASURED.centersByGraphBuild}`,
      memory: "Little, though more than Clusters: four times the centers, and the links between them.",
    },
    choose: "When there are so many vectors that comparing the question with every center takes long. FAISS’s own guide advises it from a million vectors on.",
  },
  sq: {
    name: "Rounded",
    term: "SQ",
    origin: "SQ is short for scalar quantization: each number, a scalar, is rounded by itself.",
    idea: "Keeps every number of a vector in a few bits instead of 32, on a scale learned from the vectors.",
    search: [
      "Score the first vector by its rounded numbers. The question itself is not rounded.",
      "Do the same for every other vector.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: `Scores are off by very little. ${MEASURED.roundedFound}`,
      speed: `Still reads every number of every vector. ${MEASURED.roundedTime}`,
      build: "Next to nothing: it finds the smallest and the largest number at each position, then rounds.",
      memory: "At 8 bits, 384 numbers take 384 bytes instead of 1,536. Re-checking needs the full vectors too, so then nothing is saved.",
    },
    choose: "When the vectors take more memory than you have. Of the short forms it is the one to try first: a quarter of the memory, and hardly anything missed.",
  },
  opq: {
    name: "Rotated + compressed",
    term: "OPQ",
    origin: "OPQ is short for optimized product quantization, the name in the 2013 paper that introduced it.",
    idea: "Turns the vectors before compressing them, so that their short codes lose less.",
    search: [
      "Turn the question in the same way as the stored vectors. No similarity changes by that.",
      "Compare each part of it with every typical part in its codebook, and note the results.",
      "Score each vector by adding up the results its code points to.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: `Loses less than Compressed with codes of the same length. ${MEASURED.rotatedFound}`,
      speed: "As Compressed, once the question is turned. With 384 numbers that takes as much work as 384 comparisons.",
      build: `Slow: before the codebooks, the turn has to be learned. ${MEASURED.rotatedBuild}`,
      memory: "Codes as short as those of Compressed, and a table for the turn: 0.6 MB for 384 numbers. With a few thousand vectors the table takes more than the codes.",
    },
    choose: "When codes have to be short, Compressed alone misses too much, and building may take longer.",
  },
  lsh: {
    name: "Signatures",
    term: "LSH",
    origin: "LSH is short for locality-sensitive hashing: near vectors get nearly the same bits.",
    idea: "Keeps one bit for each of many random planes: the side of the plane the vector lies on.",
    search: [
      "Note for every plane on which side of it the question lies. That row of bits is its signature.",
      "Count how many bits of each stored signature differ from it. The fewer, the higher the score.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: `Scores are rough. ${MEASURED.signaturesFound}`,
      speed: `Reads every signature, but 32 bits at a time. ${MEASURED.signaturesTime}`,
      build: "Quick: the planes are random, so there is nothing to learn.",
      memory: "At 512 bits, 64 bytes for each vector instead of 1,536. Re-checking needs the full vectors too, so then nothing is saved.",
    },
    choose: "For a quick first pick whose best are then re-checked. To save memory, take Compressed: its codes are shorter and find more.",
  },
  hnswpq: {
    name: "Graph + compressed",
    term: "HNSW-PQ",
    origin: "HNSW-PQ is an HNSW graph over vectors kept as PQ codes.",
    idea: "Follows the links of a graph, and scores the vectors on the way by their short codes.",
    search: [
      "Compare each part of the question with every typical part in its codebook, and note the results.",
      "Follow the links from layer to layer, as in Graph, and score each vector on the way by its code.",
      "On the bottom layer, follow the links of the best ones found so far.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: `Only as good as its codes. ${MEASURED.graphOfCodesFound}`,
      speed: "Meets few vectors, as Graph does, and scores each by a short sum.",
      build: "About as long as Compressed and Graph together: codebooks to learn, then every vector to link.",
      memory: "The links weigh more than the codes: about 140 bytes for each vector, beside 48 for a code of 48 parts at 8 bits. Building needs the full vectors all the same.",
    },
    choose: "When searches have to be as quick as in a graph, and there is no room to keep the full vectors.",
  },
  opqivfpq: {
    name: "Rotated + clusters + compressed",
    term: "OPQ-IVF-PQ",
    origin: "OPQ-IVF-PQ names its three parts in order: rotation, inverted file, product quantization.",
    idea: "Turns the vectors, sorts them into cells and keeps a short code of each.",
    search: [
      "Turn the question in the same way as the stored vectors. No similarity changes by that.",
      "Compare it with the center of every cell, and pick the nearest cells.",
      "Score the vectors in those cells: the result for the center, plus the results their codes point to.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: `Its codes lose less than those of Clusters + compressed. ${MEASURED.rotatedInCellsFound}`,
      speed: "Few comparisons, each a short sum, and the turn once for every question.",
      build: `Three builds, one after the other: the turn, the cells, the codebooks. ${MEASURED.rotatedInCellsBuild}`,
      memory: "As much as Clusters + compressed, plus the table for the turn: 0.6 MB for 384 numbers, however many vectors there are.",
    },
    choose: "When millions of vectors have to fit into memory with a few dozen bytes each. For a few thousand passages it has little to offer.",
  },
  custom: {
    name: "Your own",
    term: "Index factory",
    origin: "FAISS builds such an index from one line of text, with a function called index_factory.",
    idea: "Choose a part for each station, and the lab builds the index you put together.",
    search: [
      "Change the question in the way the stored vectors were changed, if they were.",
      "Find the nearest cells, if the vectors were sorted into cells.",
      "Score vectors by what was kept of them: all there are, those in the cells, or those met along the links.",
      "Return the k best. With re-checking, first compare the best few again with their full vectors.",
    ],
    trade: {
      accuracy: "Cells and links can skip a near vector, and short forms make scores estimates. Checking the best again repairs only the second.",
      speed: "Cells and links save comparisons. Codes and signatures make each comparison quicker.",
      build: "What its parts take together. Once it is built, you can see how long each of them took.",
      memory: "What its parts keep together. Once it is built, you can see how much each of them keeps.",
    },
    choose: "When you want to know what a part is worth. Build one index with it and one without, and run the benchmark on both.",
  },
};

/** The ideas the kinds rest on: the heading of each group, and what its kinds have in common. */
export const FAMILY_WORDS: Readonly<Record<FamilyId, { heading: string; line: string }>> = {
  exact: { heading: "Compare with every vector", line: "Nothing is skipped or shortened, so nothing is missed. The other kinds are measured against it." },
  part: { heading: "Search only a part", line: "The vectors are sorted when the index is built. A search looks where the nearest should be, and misses what lies elsewhere." },
  links: { heading: "Follow links", line: "Each vector is linked to others near it. A search goes from one to the next, closer and closer to the question." },
  less: { heading: "Keep less of each vector", line: "Each vector is kept in a shorter form (quantization), to save memory. A search still reads them all, and its scores are estimates." },
  both: { heading: "Combine ideas", line: "A search looks at only some of the vectors, and those are kept in a shorter form." },
  own: { heading: "Put together your own", line: "You choose the parts yourself, station by station." },
};

/** The most characters of each text. */
export const FAMILY_LIMITS = { heading: 28, line: 130 } as const;

// ---- Settings ----------------------------------------------------------- //

export type SettingKey =
  | "nlist" | "nprobe" | "M" | "efConstruction" | "efSearch" | "m" | "nbits" | "rerank"
  | "n_trees" | "leaf_size" | "search_k" | "imi_bits" | "quantizer_M" | "quantizer_efSearch" | "sq_bits" | "opq_iters" | "lsh_bits" | "pca_d";

/** What raising a setting does to one aspect. "mixed": it helps up to a point, or helps one part and hurts another. */
export type Effect = { change: "better" | "worse" | "same" | "mixed"; text: string };

type SettingText = {
  /** The plain name. The usual one is the key. */
  label: string;
  /** What it is. */
  what: string;
  /** What raising it does while everything else stays as it is. */
  raising: Readonly<Record<Aspect, Effect>>;
};

/** The most characters of each text: of every one of them where a field holds several. */
export const SETTING_LIMITS = { label: 28, what: 130, raising: 100 } as const;

const CHOSEN_WHEN_SEARCHING: Effect = { change: "same", text: "No change: it is chosen when you search." };
const NO_CHANGE: Effect = { change: "same", text: "No change." };

export const SETTINGS: Readonly<Record<SettingKey, SettingText>> = {
  nlist: {
    label: "Cells",
    what: "How many groups the vectors are sorted into.",
    raising: {
      accuracy: { change: "worse", text: "Cells get smaller, so the same number of searched cells covers less." },
      speed: { change: "mixed", text: "Fewer vectors in each searched cell, but more centers to compare first." },
      build: { change: "worse", text: "More centers to find." },
      memory: { change: "worse", text: "One more center to store for each cell: 1,536 bytes for 384 numbers." },
    },
  },
  nprobe: {
    label: "Cells searched",
    what: "How many cells a search looks into, the nearest first.",
    raising: {
      accuracy: { change: "better", text: "Fewer vectors are skipped. With all cells searched, none are." },
      speed: { change: "worse", text: "More vectors to compare." },
      build: CHOSEN_WHEN_SEARCHING,
      memory: NO_CHANGE,
    },
  },
  M: {
    label: "Links per passage",
    what: "How many neighbors a new vector is linked to; on the bottom layer it can end up with twice as many.",
    raising: {
      accuracy: { change: "better", text: "More ways to reach each vector, so fewer are missed." },
      speed: { change: "worse", text: "More links to follow, so more comparisons." },
      build: { change: "worse", text: "More links to choose and to keep in order." },
      memory: { change: "worse", text: "About 8 bytes more for each vector with every step." },
    },
  },
  efConstruction: {
    label: "Candidates while building",
    what: "How many near vectors are considered before a new one gets its links.",
    raising: {
      accuracy: { change: "better", text: "Better links. The gain gets smaller the higher you go." },
      speed: { change: "same", text: "Little change: a search follows slightly more links." },
      build: { change: "worse", text: "Every new vector looks at more candidates." },
      memory: { change: "same", text: "No change: the number of links stays the same." },
    },
  },
  efSearch: {
    label: "Candidates while searching",
    what: "How many of the best vectors found so far a search keeps while it looks for better ones.",
    raising: {
      accuracy: { change: "better", text: "Fewer misses. The gain gets smaller the higher you go." },
      speed: { change: "worse", text: "More vectors to compare." },
      build: CHOSEN_WHEN_SEARCHING,
      memory: NO_CHANGE,
    },
  },
  m: {
    label: "Parts per vector",
    what: "How many parts a vector is cut into, each of which is replaced by one code.",
    raising: {
      accuracy: { change: "better", text: "Shorter parts are described more closely." },
      speed: { change: "worse", text: "More numbers to add up for each vector." },
      build: { change: "worse", text: "One more codebook to learn for each part." },
      memory: { change: "worse", text: "At 8 bits, one byte more for each vector with every part." },
    },
  },
  nbits: {
    label: "Bits per part",
    what: "How many bits the code for one part has: 4 bits can name 16 typical parts, 8 bits 256.",
    raising: {
      accuracy: { change: "better", text: "More typical parts to choose from, so a closer match." },
      speed: { change: "worse", text: "Twice as many typical parts to compare the question with, for every bit." },
      build: { change: "worse", text: "Twice as many typical parts to learn, for every bit." },
      memory: { change: "worse", text: "Longer codes, and codebooks that double with every bit." },
    },
  },
  rerank: {
    label: "Passages re-checked",
    what: "How many of the best estimates are compared again with their full vectors; 0 means none.",
    raising: {
      accuracy: { change: "better", text: "Repairs wrong estimates, once it is higher than the number of results." },
      speed: { change: "worse", text: "A few more comparisons, each with a full vector." },
      build: CHOSEN_WHEN_SEARCHING,
      memory: { change: "worse", text: "Above 0 the full vectors must be kept too. Going higher adds nothing more." },
    },
  },
  n_trees: {
    label: "Trees",
    what: "How many trees there are, each of which has all the vectors and cuts them in places of its own.",
    raising: {
      accuracy: { change: "better", text: "What one tree has parted can share a leaf in another. The gain gets smaller the higher you go." },
      speed: { change: "worse", text: "More trees to go down, so somewhat more comparisons." },
      build: { change: "worse", text: "One more tree to grow." },
      memory: { change: "worse", text: "Each tree has planes of its own, and each plane is as long as a vector." },
    },
  },
  leaf_size: {
    label: "Passages per leaf",
    what: "How many vectors a leaf may hold; where there are more, they are cut in two again.",
    raising: {
      accuracy: { change: "worse", text: "As many candidates come from fewer leaves, so a search looks in fewer places." },
      speed: { change: "better", text: "Fewer planes to compare the question with." },
      build: { change: "better", text: "Fewer planes to find." },
      memory: { change: "better", text: "Fewer planes to keep." },
    },
  },
  search_k: {
    label: "Candidates collected",
    what: "How many vectors a search collects from the leaves to compare them with the question.",
    raising: {
      accuracy: { change: "better", text: "More leaves are opened, so fewer near vectors are missed." },
      speed: { change: "worse", text: "More vectors to compare." },
      build: CHOSEN_WHEN_SEARCHING,
      memory: NO_CHANGE,
    },
  },
  imi_bits: {
    label: "Bits per half",
    what: "How many centers each half gets: 5 bits give 32, and every pair of them is a cell, which makes 1,024.",
    raising: {
      accuracy: { change: "worse", text: "Cells get smaller, so the same number of searched cells covers less." },
      speed: { change: "mixed", text: "Fewer vectors in each searched cell, but twice as many centers to compare, for every bit." },
      build: { change: "worse", text: "Twice as many centers to find, for every bit." },
      memory: { change: "worse", text: "Twice as many centers and four times as many cells, for every bit." },
    },
  },
  quantizer_M: {
    label: "Links per cell",
    what: "How many near centers a center is linked to; on the bottom layer it can end up with twice as many.",
    raising: {
      accuracy: { change: "better", text: "The nearest cells are found more surely. The gain is soon small." },
      speed: { change: "worse", text: "Slightly more centers to compare." },
      build: { change: "same", text: "Little change: finding the centers takes far longer than linking them." },
      memory: { change: "worse", text: "About 8 bytes more for each cell with every step." },
    },
  },
  quantizer_efSearch: {
    label: "Candidate cells",
    what: "How many of the nearest centers found so far a search keeps while it looks for nearer ones.",
    raising: {
      accuracy: { change: "better", text: "The nearest cells are found more surely. A little above “Cells searched” is enough." },
      speed: { change: "worse", text: "More centers to compare." },
      build: CHOSEN_WHEN_SEARCHING,
      memory: NO_CHANGE,
    },
  },
  sq_bits: {
    label: "Bits per number",
    what: "How finely each number is rounded: 8 bits tell 256 steps apart, 6 bits 64, and 4 bits only 16.",
    raising: {
      accuracy: { change: "better", text: "Smaller steps, so scores come closer to the true ones." },
      speed: { change: "same", text: "Little change: every number is read all the same." },
      build: { change: "same", text: "Little change: rounding is done in no time." },
      memory: { change: "worse", text: "With 384 numbers, 48 bytes more for each vector with every bit." },
    },
  },
  opq_iters: {
    label: "Rounds of learning",
    what: "How often the turn is improved after the first try; 0 keeps the first.",
    raising: {
      accuracy: { change: "mixed", text: "Helps a little with a few hundred vectors. With more, the first try has nearly all of the gain." },
      speed: NO_CHANGE,
      build: { change: "worse", text: "Every round compresses the vectors once more." },
      memory: NO_CHANGE,
    },
  },
  lsh_bits: {
    label: "Bits per passage",
    what: "How many random planes there are, each of which gives every signature one bit.",
    raising: {
      accuracy: { change: "better", text: "More planes tell two vectors apart more finely. The gain gets smaller the higher you go." },
      speed: { change: "worse", text: "Longer signatures to compare." },
      build: { change: "worse", text: "More planes to find the side of." },
      memory: { change: "worse", text: "4 bytes more for each vector with every 32 bits." },
    },
  },
  pca_d: {
    label: "Numbers kept",
    what: "How many numbers a vector keeps: one for each of the directions in which the vectors differ most.",
    raising: {
      accuracy: { change: "better", text: "Less is lost, so fewer near vectors are missed." },
      speed: { change: "worse", text: "More numbers to read for each score, where vectors are kept whole or rounded." },
      build: { change: "worse", text: "More numbers to work out for each vector, and longer vectors for the parts after it." },
      memory: { change: "worse", text: "Longer vectors to keep, and a longer table of directions." },
    },
  },
};

/** What there is to say about a setting, by the key it has in the lab. */
export function settingText(key: string): SettingText {
  const text = Object.entries(SETTINGS).find(([known]) => known === key)?.[1];
  if (!text) throw new Error(`There is nothing to say about a setting “${key}”.`);
  return text;
}

// ---- What is measured --------------------------------------------------- //

export type MeasureKey = "recall" | "time" | "questionsPerSecond" | "build" | "size" | "compared";

type MeasureText = {
  /** The plain name. */
  label: string;
  /** The usual name. */
  term: string;
  what: string;
};

/** The most characters of each text. */
export const MEASURE_LIMITS = { label: 22, term: 30, what: 180 } as const;

export const MEASURES: Readonly<Record<MeasureKey, MeasureText>> = {
  recall: {
    label: "Recall",
    term: "recall@k",
    what: "The share of the true nearest k that the index found, averaged over the questions. The exact scan says which those are.",
  },
  time: {
    label: "Time per question",
    term: "latency",
    what: "How long one search takes on your device: half of the questions took less, half took more. Turning the question into a vector is not counted.",
  },
  questionsPerSecond: {
    label: "Questions per second",
    term: "queries per second (QPS)",
    what: "How many questions your device can search for in a second, asked one after another.",
  },
  build: {
    label: "Build time",
    term: "build time",
    what: "How long it took to make the index. It has to be made again when your passages or a build setting change.",
  },
  size: {
    label: "Size",
    term: "index size",
    what: "The memory the index takes beside the passages’ own vectors; an exact scan takes none. Where it still reads those vectors, they add 4 bytes for each of their numbers.",
  },
  compared: {
    label: "Compared",
    term: "distance computations",
    what: "How many of the passages a question was compared with, whole or in short form, on average. Unlike time, it does not depend on your device.",
  },
};

// ---- Beside the benchmark and the map ------------------------------------ //

/** The most characters of each text. */
export const LAB_TEXT_LIMITS = { passagesAsQuestions: 110, mapShows: 90 } as const;

/** Said where passages of the same files stand in for questions. */
export const PASSAGES_AS_QUESTIONS = "A passage used as a question finds itself first, so recall comes out higher than with real questions.";

/** What a map leaves out. `explained` is the share that each of its two directions holds. */
export const mapShows = ([x, y]: readonly [number, number]): string => `The two directions of the map hold ${formatShare(x + y)} of the differences between the vectors.`;

export const NOTE_LIMITS = { title: 40, paragraphs: 330 } as const;

/** Why nobody needs an index for their own files, and what the lab is for all the same. */
export const SMALL_LIBRARY_NOTE: Readonly<{ title: string; paragraphs: readonly string[] }> = {
  title: "What these indexes are for",
  paragraphs: [
    `An exact scan of one person’s files is already instant: ${MEASURED.scanOfFew} No vector index here will feel faster. Build them to see what each one saves, and what it misses in return.`,
    `With a million vectors that changes. At 384 numbers each they fill 1.5 GB, and an exact scan reads it all for every question. ${MEASURED.aMillion}`,
    "The stress test shows on your own device how this begins, with 20,000 to 100,000 made-up vectors. Its results say nothing about your files.",
  ],
};
