/** One question in an index and in the exact scan: what each found, why the index missed what it missed, and what it did. */

import { marksOf, type Mark } from "@/components/lab/map/marks";
import type { Plan } from "@/lib/lab/parts";
import type { Hit, SearchResult, SearchStep } from "@/lib/lab/types";
import { inARow } from "@/lib/lab/words";
import { INDEXES } from "@/lib/learn/indexes";
import { SEARCH_WORDS } from "@/lib/learn/parts";
import { formatNumber, formatPlace, plural } from "@/lib/utils/format";
import { cutInto } from "../buildSteps";
import { numbersLeft, planOf, shortFormOf } from "../plan";
import type { RoomIndex } from "../room";

/** How many cells an index has, and the cell of every passage. */
export type Cells = { nlist: number; cellOf: Int32Array };

/** A search in an index, with its cells if it has any. */
export type Searched = { index: RoomIndex; result: SearchResult; cells: Cells | null };

/** A passage in one of the two lists, and what there is to say about its place there. */
export type Entry = { mark: Mark; note: string | null };

/** What a question is scored against in place of the whole vectors. */
const SHORT_FORMS = {
  sq: { one: "rounded vector", about: SEARCH_WORDS.rounded },
  pq: { one: "code", about: INDEXES.pq.search[2] },
  lsh: { one: "signature", about: SEARCH_WORDS.signatures },
  pca: { one: "shorter vector", about: SEARCH_WORDS.shorterVectors },
} as const;

const shortForm = (plan: Plan | null) => {
  const id = plan && shortFormOf(plan);
  return id && { id, ...SHORT_FORMS[id] };
};

type StepOf<T extends SearchStep["type"]> = Extract<SearchStep, { type: T }>;
const all = <T extends SearchStep["type"]>({ steps = [] }: SearchResult, type: T): StepOf<T>[] => steps.filter((step): step is StepOf<T> => step.type === type);

/**
 * What the index found, in its order, and what the exact scan found, in its own; without an index, the exact scan alone.
 * `right`: how many of the exact scan's the index has. `estimated`: its scores come from short forms, and none was checked
 * with the full vectors.
 */
export function besides(searched: Searched | null, truth: readonly Hit[]): { own: Entry[]; exact: Entry[]; right: number; estimated: boolean } {
  const marks = marksOf(searched?.result.hits ?? truth, truth);
  const missed = new Set(marks.flatMap(({ kind, id }) => (kind === "missed" ? [id] : [])));
  const placeInTruth = (id: number) => truth.findIndex((hit) => hit.id === id) + 1;
  const nearest = truth.length === 1 ? "Not the nearest one" : `Not one of the ${formatNumber(truth.length)} nearest`;
  return {
    own: marks.flatMap((mark): Entry[] => {
      if (mark.kind === "missed") return [];
      const place = placeInTruth(mark.id);
      return [{ mark, note: mark.kind === "instead" ? nearest : place && place !== mark.place ? `${formatPlace(place)} in the exact scan` : null }];
    }),
    exact: truth.map(({ id, score }, i): Entry => {
      const place = i + 1;
      return searched && missed.has(id) ? { mark: { id, score, place, kind: "missed" }, note: `Missed. ${whyMissed(id, searched)}` } : { mark: { id, score, place, kind: "found" }, note: null };
    }),
    right: truth.length - missed.size,
    estimated: searched !== null && all(searched.result, "codes").length > 0 && !all(searched.result, "rerank").length,
  };
}

function whyMissed(id: number, { index, result, cells }: Searched): string {
  if (all(result, "leaf").length) return "None of the opened leaves holds it.";
  const cell = cells?.cellOf[id];
  if (cell !== undefined && all(result, "cells").some(({ probed }) => !probed.includes(cell))) return `It is in cell ${formatNumber(cell + 1)}, which was not searched.`;
  if (all(result, "layer").some(({ level, visited }) => !level && !visited.includes(id))) return "No link that was followed leads to it.";
  const short = shortForm(planOf(index));
  if (!short) return "It was compared, and still not returned.";
  return `Its ${short.one} scored too low${all(result, "rerank").length ? " to be re-checked" : ""}.`;
}

/** One thing an index did in a search. `about` is what there is to say of it in general. */
type Did = { name: string; result: string; about: string };

/** A search in words and numbers, in the order it went. `nameOf` names a passage inside a sentence. */
export function whatItDid(searched: Searched, nameOf: (id: number) => string): Did[] {
  const plan = planOf(searched.index);
  return plan ? throughStations(plan, searched, nameOf) : downTheTrees(searched);
}

function throughStations(plan: Plan, { index: { params, dim }, result, cells }: Searched, nameOf: (id: number) => string): Did[] {
  const numbers = numbersLeft(plan, params, dim);
  const did: Did[] = [];
  if (plan.change === "opq") did.push({ name: "Change the question", result: "Turned like the vectors", about: SEARCH_WORDS.turned });
  if (plan.change === "pca") did.push({ name: "Change the question", result: `${formatNumber(dim)} numbers became ${formatNumber(numbers)}`, about: SEARCH_WORDS.shortened });

  const short = shortForm(plan);
  const codebooks = (about: string): Did => ({ name: "Compare with the codebooks", result: `${plural(params.m, "part")}, each with ${plural(2 ** params.nbits, "typical part")}`, about });
  if (plan.visit === "graph") {
    if (short?.id === "pq") did.push(codebooks(INDEXES.pq.search[1]));
    did.push(...downTheLayers(all(result, "layer"), short?.one ?? null, nameOf));
    // With whole vectors, what the bottom layer found is what is returned.
    return short ? [...did, returned(result, INDEXES.pq.search[3])] : did;
  }

  const again = all(result, "rerank")[0]?.candidates.length ?? 0;
  const probed = all(result, "cells")[0]?.probed;
  if (cells && probed) {
    const opened = new Set(probed);
    const inside = cells.cellOf.reduce((sum, cell) => sum + Number(opened.has(cell)), 0);
    did.push(...toTheCells(plan, { cells, probed, compared: result.compared - inside - again }));
    if (short?.id === "pq") did.push(codebooks(INDEXES.ivfpq.search[1]));
    did.push(short
      ? { name: `Score the ${short.one}s in them`, result: `${plural(inside, short.one)} scored`, about: short.id === "pq" ? INDEXES.ivfpq.search[2] : short.about }
      : { name: "Compare with what is in them", result: `${plural(inside, "passage")} compared`, about: INDEXES.ivf.search[2] });
  } else if (short) {
    if (short.id === "pq") did.push({ name: "Cut the question into parts", result: cutInto(params.m, numbers), about: INDEXES.pq.search[0] }, codebooks(INDEXES.pq.search[1]));
    did.push({ name: `Score every ${short.one}`, result: `${plural(result.compared - again, short.one)} scored`, about: short.about });
  } else {
    did.push({ name: "Compare with every vector", result: `${plural(result.compared, "passage")} compared`, about: SEARCH_WORDS.everyVector });
  }
  return [...did, returned(result, short ? INDEXES.pq.search[3] : INDEXES.ivf.search[3])];
}

/** `compared`: the centers that were met on the way to the cells. */
function toTheCells({ sort, keep, change }: Plan, { cells: { nlist }, probed, compared }: { cells: Cells; probed: readonly number[]; compared: number }): Did[] {
  const which = probed.length === nlist ? `All ${plural(nlist, "cell")}` : `${probed.length === 1 ? "Cell" : "Cells"} ${aDozen(probed.map((cell) => formatNumber(cell + 1)))}, out of ${formatNumber(nlist)}`;
  const picked = { name: "Pick the nearest cells", result: which, about: INDEXES.ivf.search[1] };
  if (sort === "ivfhnsw") return [{ name: "Follow the links between centers", result: `${formatNumber(compared)} of ${plural(nlist, "center")} compared`, about: SEARCH_WORDS.centersByGraph }, picked];
  if (sort === "imi") return [{ name: "Compare each half with its centers", result: `${plural(compared, "center")} compared`, about: SEARCH_WORDS.halfCenters }, picked];
  if (keep || change === "pca") return [{ ...picked, about: INDEXES.ivfpq.search[0] }];
  return [{ name: "Compare with the centers", result: `${plural(compared, "center")} compared`, about: INDEXES.ivf.search[0] }, picked];
}

/** `scored`: what stands for a vector in this graph; null where a search compares with the vectors themselves. */
function downTheLayers(layers: readonly StepOf<"layer">[], scored: string | null, nameOf: (id: number) => string): Did[] {
  const [enter, step, down, bottom] = INDEXES.hnsw.search;
  return layers.map(({ level, entered, left, visited }, i) => ({
    name: level ? `Layer ${level}` : "Bottom layer",
    result: `${scored ? `${plural(visited.length, scored)} scored` : `${plural(visited.length, "passage")} compared`}, ${entered === left ? `staying at ${nameOf(entered)}` : `moving from ${nameOf(entered)} to ${nameOf(left)}`}`,
    about: !level ? (scored ? SEARCH_WORDS.bottomLayer : bottom) : i ? down : `${enter} ${step}`,
  }));
}

function downTheTrees({ index: { params }, result }: Searched): Did[] {
  const leaves = all(result, "leaf");
  // Every tree has one leaf the question falls into. A few candidates can be enough before each tree had its turn.
  const own = leaves.filter(({ crossed }) => crossed === 0);
  const across = leaves.filter(({ crossed }) => crossed > 0);
  const planesOf = (some: typeof leaves) => some.reduce((sum, { planes }) => sum + planes, 0);
  const trees = params.n_trees;
  const where = trees === 1 ? "the tree" : `${own.length === trees ? "each" : formatNumber(own.length)} of the ${formatNumber(trees)} trees`;
  return [
    { name: "Go down the trees", result: `${plural(planesOf(own), "plane")} tested, and one leaf opened in ${where}`, about: SEARCH_WORDS.ownLeaves },
    ...(across.length ? [{ name: "Open the leaves next to them", result: `${plural(planesOf(across), "more plane")} tested, and ${plural(across.length, "more leaf", "more leaves")} opened`, about: SEARCH_WORDS.leavesAcross }] : []),
    { name: "Compare with what is in them", result: `${plural(result.compared - planesOf(leaves), "passage")} compared`, about: SEARCH_WORDS.inLeaves },
    returned(result, INDEXES.ivf.search[3]),
  ];
}

function returned(result: SearchResult, about: string): Did {
  const again = all(result, "rerank")[0]?.candidates;
  return again
    ? { name: "Re-check the best", result: `${plural(again.length, "passage")} compared again in full, ${formatNumber(result.hits.length)} returned`, about }
    : { name: "Return the best", result: `${plural(result.hits.length, "passage")} returned`, about };
}

/** "7, 12 and 3"; after a dozen only how many more there are. */
const aDozen = (words: string[]): string => inARow(words.length > 13 ? [...words.slice(0, 12), `${formatNumber(words.length - 12)} more`] : words);
