/**
 * The recipes made of parts: one for every plan that has a name, and "Your own", where the part at each station is a
 * setting like any other.
 */

import {
  compose, inFaiss, numbersFor, problemsOf, settingsOf, STATIONS, type ComposedIndex, type InFaiss, type Parts, type PlacedSetting, type Station,
} from "./compose";
import { flat } from "./flat";
import { PLANS, type ComposedKind, type Plan, type Progress, type Settings } from "./parts";
import type { ParamSpec, Recipe, Vectors } from "./types";

export type ComposedRecipe = Omit<Recipe, "kind" | "build"> & {
  kind: ComposedKind;
  /** The parts these settings choose. Only those of "Your own" have a choice. */
  planOf(settings: Settings): Plan;
  /** What an index with these settings is called. One of "Your own" is called after its parts. */
  nameOf(settings: Settings): string;
  /**
   * How FAISS writes the index these settings make, or why it has none like it. `settings` are complete, as
   * `suggestedParams` gives them; `dim` is how many numbers the vectors of the passages have.
   */
  inFaiss(settings: Settings, dim: number): InFaiss;
  /** What `suggestedParams` asks for a setting, given those before it: with fewer numbers per vector, fewer parts to cut it into. */
  suggest(spec: ParamSpec, settings: Settings, count: number, dim: number): number;
  /** What `checkParams` asks too: what is wrong with a setting because of the others, where its own range cannot say. */
  problem(key: string, settings: Settings, dim: number): string | null;
  build(vectors: Vectors, params: Record<string, number>, seed: number, onProgress?: Progress): ComposedIndex;
};

type Named = keyof typeof PLANS;

const NAMES: Readonly<Record<Named, string>> = {
  sq: "Rounded",
  lsh: "Signatures",
  opq: "Rotated + compressed",
  ivfhnsw: "Clusters via a graph",
  hnswpq: "Graph + compressed",
  opqivfpq: "Rotated + clusters + compressed",
  imi: "Two-part clusters",
};

/** What can be chosen at each station. A setting is a number, so a choice is given as its place here. */
const CHOICES: { readonly [At in Station]: readonly Plan[At][] } = {
  change: [null, "opq", "pca"],
  sort: [null, "ivf", "ivfhnsw", "imi"],
  keep: [null, "sq", "pq", "lsh"],
  visit: ["scan", "graph"],
};

/** "Your own" starts from clusters of rounded vectors: a good index, and none of the named ones. */
const START: Readonly<Record<Station, number>> = { change: 0, sort: 1, keep: 1, visit: 0 };

/** What each station is called as a setting, and the choice that does nothing there. */
const WORDS: Readonly<Record<Station, { label: string; plain: string; term?: string }>> = {
  change: { label: "Change", plain: "Leave as they are" },
  sort: { label: "Sorting", plain: "No grouping" },
  keep: { label: "Short form", plain: "Whole vectors", term: "Flat" },
  visit: { label: "Visit", plain: "Every vector of the chosen part" },
};

const EVERY_PLAN: readonly Plan[] = CHOICES.change.flatMap((change) =>
  CHOICES.sort.flatMap((sort) => CHOICES.keep.flatMap((keep) => CHOICES.visit.map((visit) => ({ change, sort, keep, visit })))),
);

/** What is chosen at a station. A place where there is no choice is a mistake: leaving the station out instead would build another index than was asked for. */
function chosenAt<At extends Station>(station: At, place: number = START[station]): Plan[At] {
  const choice = CHOICES[station][place];
  if (choice === undefined) throw new RangeError(`${WORDS[station].label} has no choice number ${place}. It has ${CHOICES[station].length}, counted from 0.`);
  return choice;
}

const chosenPlan = ({ change, sort, keep, visit }: Settings): Plan => ({
  change: chosenAt("change", change), sort: chosenAt("sort", sort), keep: chosenAt("keep", keep), visit: chosenAt("visit", visit),
});

/** The choices of "Your own" that lead to a plan, as settings: with those of a named kind, it can be opened there. */
export const choicesFor = (plan: Plan): Record<Station, number> => ({
  change: CHOICES.change.indexOf(plan.change),
  sort: CHOICES.sort.indexOf(plan.sort),
  keep: CHOICES.keep.indexOf(plan.keep),
  visit: CHOICES.visit.indexOf(plan.visit),
});

function choiceAt(station: Station, parts: Parts): ParamSpec {
  const { label, plain, term } = WORDS[station];
  const choices = CHOICES[station].map((id, value) => {
    if (id === null || id === "scan") return { value, label: plain, term };
    if (id === "graph") return { value, label: "Follow a graph", term: parts.hnsw.term };
    return { value, label: parts[id].name, term: parts[id].term };
  });
  return { key: station, label, when: "build", min: 0, max: choices.length - 1, step: 1, default: START[station], choices };
}

/** "Fewer numbers + clusters + rounded". With no part chosen it is the exact scan. */
function calledAfterItsParts({ change, sort, keep, visit }: Plan, parts: Parts): string {
  const names = [change, sort, visit === "graph" ? "hnsw" as const : null, keep].flatMap((id) => (id ? [parts[id].name] : []));
  const [first = flat.name, ...others] = names;
  return [first, ...others.map((name) => name.toLowerCase())].join(" + ");
}

const idOf = (plan: Plan): string => STATIONS.map((station) => plan[station]).join(" ");

/**
 * Every setting of every part, each of which applies when its part is chosen. Parts that take each other's place may allow
 * the same setting different values, and so it can be here more than once. For any plan, one of them applies.
 */
function everySetting(parts: Parts): PlacedSetting[] {
  const all: (PlacedSetting & { plans: Set<string> })[] = [];
  for (const plan of EVERY_PLAN) {
    for (const { station, spec } of settingsOf(plan, parts)) {
      const known = all.find((one) => one.station === station && one.spec === spec);
      if (known) known.plans.add(idOf(plan));
      else all.push({ station, spec, plans: new Set([idOf(plan)]) });
    }
  }
  return all.map(({ station, spec, plans }) => ({ station, spec: { ...spec, only: (settings) => plans.has(idOf(chosenPlan(settings))) } }));
}

/** The recipes, made with these parts: the named ones in the order of `PLANS`, and "Your own" last. */
export function composedRecipes(parts: Parts): ComposedRecipe[] {
  const made = (kind: ComposedKind, params: ParamSpec[], planOf: (settings: Settings) => Plan) => ({
    kind, params, planOf,
    inFaiss: (settings: Settings, dim: number) => inFaiss(planOf(settings), parts, settings, dim),
    suggest: (spec: ParamSpec, settings: Settings, count: number, dim: number) =>
      spec.suggest?.(count, numbersFor(spec, planOf(settings), parts, settings, dim)) ?? spec.default,
    problem: (key: string, settings: Settings, dim: number) => problemsOf(planOf(settings), parts, settings, dim).find((one) => one.key === key)?.message ?? null,
  });

  const named = (Object.keys(PLANS) as Named[]).map((kind): ComposedRecipe => {
    const plan = PLANS[kind];
    return {
      ...made(kind, settingsOf(plan, parts).map(({ spec }) => spec), () => plan),
      name: NAMES[kind],
      nameOf: () => NAMES[kind],
      build: (vectors, given, seed, onProgress) => compose({ kind, plan, parts }, vectors, given, seed, onProgress),
    };
  });

  const every = everySetting(parts);
  const under = (at: Station | null) => every.filter(({ station }) => station === at).map(({ spec }) => spec);
  // Each choice, and right after it the settings of what can be chosen there.
  const params = [...STATIONS.flatMap((station) => [choiceAt(station, parts), ...under(station)]), ...under(null)];
  const own: ComposedRecipe = {
    ...made("custom", params, chosenPlan),
    name: "Your own",
    nameOf: (settings) => calledAfterItsParts(chosenPlan(settings), parts),
    build(vectors, given, seed, onProgress) {
      const plan = chosenPlan(given);
      const index = compose({ kind: "custom", plan, parts }, vectors, given, seed, onProgress);
      return { ...index, params: { ...choicesFor(plan), ...index.params } };
    },
  };
  return [...named, own];
}
