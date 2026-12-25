/**
 * The engine of composed indexes: it puts the parts of a plan together, station by station, and sends every search
 * through the same stations. What stations and parts are is said in `parts.ts`. This file knows their order, what they
 * owe each other and what they cost together. How a part works is told in its own file, in `parts/`.
 */

import { formatNumber } from "@/lib/utils/format";
import type {
  ChangeMaker, Changed, ComposedAnatomy, ComposedKind, Graph, GraphMaker, KeepMaker, Kept, Plan, Progress, Settings, Sorted, SortMaker, Work,
} from "./parts";
import { PARTS, RERANK } from "./pq";
import type { ParamProblem } from "./recipes";
import type { BuiltIndex, Hit, ParamSpec, SearchStep, Vectors } from "./types";
import { TopK, checkQuery, dot, setting } from "./vectors";

type Part = ChangeMaker | SortMaker | KeepMaker | GraphMaker;

/** Every part there is, by its id. */
export type Parts = Readonly<
  Record<ChangeMaker["id"], ChangeMaker> & Record<SortMaker["id"], SortMaker> & Record<KeepMaker["id"], KeepMaker> & Record<GraphMaker["id"], GraphMaker>
>;

/** Like every built index, but of a composed kind and with the anatomy of one. */
export type ComposedIndex = Omit<BuiltIndex, "kind" | "anatomy"> & { readonly kind: ComposedKind; anatomy(): ComposedAnatomy };

export type Station = keyof Plan;
/** In the order in which the vectors go through them. */
export const STATIONS: readonly Station[] = ["change", "sort", "keep", "visit"];

/** The part a plan has at each station; null where it leaves the vectors as they are, or scores every one. */
function partsOf(plan: Plan, parts: Parts) {
  return {
    change: plan.change && parts[plan.change],
    sort: plan.sort && parts[plan.sort],
    keep: plan.keep && parts[plan.keep],
    visit: plan.visit === "graph" ? parts.hnsw : null,
  };
}

/** Whether what a plan scores are the true similarities. A rotation leaves them as they are; fewer numbers and short forms do not. */
const isExact = ({ change, keep }: Plan): boolean => keep === null && change !== "pca";

/** How many numbers a vector has once it has been changed. */
const numbersLeft = ({ change }: Plan, parts: Parts, settings: Settings, dim: number): number =>
  (change && parts[change].dimAfter?.(settings, dim)) ?? dim;

// ------------------------------------------------------------------------------------------------ its settings

/** A setting, and the station whose part has it: null for the last check, which belongs to none. */
export type PlacedSetting = { station: Station | null; spec: ParamSpec };

/** The settings of a plan, in the order of the stations. One that two parts share stands at the first of them. */
export function settingsOf(plan: Plan, parts: Parts): PlacedSetting[] {
  const chosen = partsOf(plan, parts);
  const placed: PlacedSetting[] = [];
  for (const station of STATIONS) {
    for (const spec of chosen[station]?.params ?? []) {
      if (!placed.some((one) => one.spec.key === spec.key)) placed.push({ station, spec });
    }
  }
  if (!isExact(plan)) placed.push({ station: null, spec: RERANK });
  return placed;
}

/**
 * How many numbers a vector has for the part with this setting, which is what a value is suggested by: the change gets
 * vectors as they are, and every part after it what that leaves of them.
 */
export function numbersFor({ key }: ParamSpec, plan: Plan, parts: Parts, settings: Settings, dim: number): number {
  const ofChange = plan.change && parts[plan.change].params.some((one) => one.key === key);
  return ofChange ? dim : numbersLeft(plan, parts, settings, dim);
}

const CELLS_AND_GRAPH = "A graph links all passages in one pile, so it cannot be combined with cells. Leave out the cells, or leave out the graph.";

/**
 * What makes no sense about a plan with these settings, for vectors of `dim` numbers, in words for the person who chose
 * them. The key is that of a setting, or the name of a station.
 */
export function problemsOf(plan: Plan, parts: Parts, settings: Settings, dim: number): ParamProblem[] {
  const problems: ParamProblem[] = [];
  if (plan.sort && plan.visit === "graph") problems.push({ key: "sort", message: CELLS_AND_GRAPH });
  const { change } = partsOf(plan, parts);
  const left = numbersLeft(plan, parts, settings, dim);
  if (change && plan.keep === "pq" && left < dim && settings.m > left) {
    const numbers = `${formatNumber(left)} numbers that ${change.name} (${change.term}) leaves of a vector`;
    problems.push({ key: PARTS.key, message: `${PARTS.label} cannot be more than the ${numbers}. Choose fewer parts, or keep more numbers.` });
  }
  return problems;
}

/** Every setting of a plan as it is used: as given and brought to a value it can have, or else as suggested for these vectors. */
function complete(plan: Plan, parts: Parts, given: Settings, vectors: Vectors): Record<string, number> {
  const settings: Record<string, number> = {};
  for (const { spec } of settingsOf(plan, parts)) {
    const value = setting(spec, given[spec.key], { ...vectors, dim: numbersFor(spec, plan, parts, settings, vectors.dim) });
    // Parts are built only with the steps of a setting. A search takes any value in the range.
    const step = spec.when === "build" ? spec.step : 1;
    settings[spec.key] = spec.min + Math.round((value - spec.min) / step) * step;
  }
  // No more numbers can be kept, and no more parts cut, than there are numbers.
  if ("pca_d" in settings) settings.pca_d = Math.min(settings.pca_d, vectors.dim);
  if ("m" in settings) settings.m = Math.min(settings.m, numbersLeft(plan, parts, settings, vectors.dim));
  return settings;
}

// ------------------------------------------------------------------------------------------------ its name in FAISS

/** The same index as FAISS's index factory takes it, or why FAISS has none like it. */
export type InFaiss = { factory: string; why: null } | { factory: null; why: string };

/** `settings` has every setting of the plan; `dim` is how many numbers the vectors of the passages have. */
export function inFaiss(plan: Plan, parts: Parts, settings: Settings, dim: number): InFaiss {
  const { change, sort, keep, visit } = partsOf(plan, parts);
  const none = (why: string): InFaiss => ({ factory: null, why });
  if (sort && visit) return none(CELLS_AND_GRAPH);
  if (plan.keep === "lsh" && (sort || visit)) return none(`FAISS keeps signatures of this kind only in one pile, not behind ${sort ? "cells" : "a graph"}.`);
  const left = numbersLeft(plan, parts, settings, dim);
  const cuts = [...(plan.sort === "imi" ? [2] : []), ...(plan.change === "opq" || plan.keep === "pq" ? [settings.m] : [])];
  const uneven = cuts.find((pieces) => left % pieces !== 0);
  if (uneven) return none(`FAISS cuts a vector only into parts of the same length, and ${formatNumber(left)} numbers cannot be cut into ${formatNumber(uneven)} of those.`);
  const written = [change, sort ?? visit, keep].flatMap((part) => (part ? [part.factory(settings)] : []));
  if (!keep) written.push("Flat");
  if (!isExact(plan) && settings.rerank > 0) written.push("Refine(Flat)");
  return { factory: written.join(","), why: null };
}

// ------------------------------------------------------------------------------------------------ building it

/**
 * How long the parts take against each other: `once` whatever the number of vectors, and `each` for every one of them. As
 * measured over 300 to 20,000 vectors of 384 numbers with the settings suggested for them, and rounded: it only decides
 * how far each part moves the progress on. Of a change, `once` is learning it and `each` is changing a vector.
 */
const WORK: Readonly<Record<Part["id"], { once: number; each: number }>> = {
  opq: { once: 5000, each: 0.4 }, pca: { once: 300, each: 0.2 },
  ivf: { once: 10, each: 0.7 }, ivfhnsw: { once: 10, each: 2.7 }, imi: { once: 10, each: 0.7 },
  sq: { once: 1, each: 0.01 }, pq: { once: 10, each: 2 }, lsh: { once: 10, each: 0.1 },
  hnsw: { once: 10, each: 2 },
};
const workOf = (id: Part["id"], count: number): number => WORK[id].once + WORK[id].each * count;

type Stations = {
  changed: Changed | null;
  sorted: Sorted | null;
  /** What a question is scored against: short forms, or the vectors themselves. */
  kept: Pick<Kept, "scorer">;
  graph: Graph | null;
  built: ComposedAnatomy["built"];
};

/**
 * Sends the vectors through the stations. The changed vectors are as large as the passages' own, so only a plan without
 * a short form keeps them. What this returns must not hold on to them in any other plan, and a part may hold on to the
 * progress function it was given: that is why the functions made for that are not made in here.
 */
function goThrough(plan: Plan, parts: Parts, vectors: Vectors, settings: Settings, seed: number, onProgress?: Progress): Stations {
  const { change, sort, keep, visit } = partsOf(plan, parts);
  const { run, built } = inTurn([change, sort, keep, visit].filter((part) => part !== null), vectors.count, onProgress);
  const first = change && run("change", change, (report) => changeThem(change, vectors, settings, seed, !keep, report));
  const own = first?.own ?? vectors;
  const sorted = sort && run("sort", sort, (report) => sort.train(own, settings, seed, report));
  const kept = keep && run("keep", keep, (report) => keep.train(own, settings, seed, sorted, report));
  const graph = visit && run("visit", visit, (report) => visit.build(own, settings, seed, report));
  return { changed: first && first.changed, sorted, kept: kept ?? themselves(own), graph, built };
}

/** Runs the stations of a plan one after another, tells how far all of them together are, and notes what each took and keeps. */
function inTurn(chosen: readonly Part[], count: number, onProgress?: Progress) {
  const all = chosen.reduce((sum, { id }) => sum + workOf(id, count), 0);
  const built: ComposedAnatomy["built"] = [];
  let before = 0;
  function run<Made extends { readonly bytes: number }>(station: Station, { id }: Part, make: (onProgress: Progress) => Made): Made {
    const work = workOf(id, count);
    const start = performance.now();
    const made = make((done) => onProgress?.((before + done * work) / all));
    built.push({ station, part: id, ms: performance.now() - start, bytes: made.bytes });
    before += work;
    onProgress?.(before / all);
    return made;
  }
  return { run, built };
}

/** Learns a change and makes it to every vector. `searched`: whether the index goes on to search in the changed ones, so that they are part of it. */
function changeThem(change: ChangeMaker, vectors: Vectors, settings: Settings, seed: number, searched: boolean, onProgress: Progress) {
  const { data, dim, count } = vectors;
  const learning = WORK[change.id].once / workOf(change.id, count);
  const changed = change.train(vectors, settings, seed, (done) => onProgress(done * learning));
  const own: Vectors = { data: new Float32Array(count * changed.dim), dim: changed.dim, count };
  for (let i = 0; i < count; i++) {
    changed.apply(data, i * dim, own.data, i * own.dim);
    if (i % 1024 === 0) onProgress(learning + (i / count) * (1 - learning));
  }
  return { changed, own, bytes: changed.bytes + (searched ? own.data.byteLength : 0) };
}

function themselves({ data, dim }: Vectors): Stations["kept"] {
  return { scorer: (query) => (id) => dot(query, 0, data, id * dim, dim) };
}

/**
 * Builds the index a plan describes. Throws when the plan or its settings make no sense, with a sentence for the person
 * who chose them. A setting that is left out is suggested. The same vectors, plan, settings and seed give the same index.
 */
export function compose(
  { kind, plan, parts }: { kind: ComposedKind; plan: Plan; parts: Parts },
  vectors: Vectors,
  given: Settings,
  seed: number,
  onProgress?: Progress,
): ComposedIndex {
  const { data, count, dim } = vectors;
  const settings = complete(plan, parts, given, vectors);
  const problems = problemsOf(plan, parts, { ...settings, ...given }, dim);
  if (problems.length) throw new Error(problems.map(({ message }) => message).join(" "));

  const { changed, sorted, kept, graph, built } = goThrough(plan, parts, vectors, settings, seed, onProgress);
  if (sorted && "nlist" in settings) settings.nlist = sorted.cells; // fewer, when there are fewer different vectors
  const specs = settingsOf(plan, parts).map(({ spec }) => spec);
  const searchSpecs = specs.filter(({ when }) => when === "search");
  const exact = isExact(plan);

  return {
    kind,
    params: Object.fromEntries(specs.filter(({ when }) => when === "build").map(({ key }) => [key, settings[key]])),
    count,
    dim,
    bytes: built.reduce((sum, { bytes }) => sum + bytes, 0),
    keepsVectors: (!plan.change && !plan.keep) || (!exact && settings.rerank > 0),

    search(query, k, opts) {
      checkQuery(query, dim);
      const now: Record<string, number> = { ...settings };
      for (const spec of searchSpecs) now[spec.key] = setting(spec, opts?.[spec.key] ?? settings[spec.key], vectors);
      const steps: SearchStep[] | undefined = opts?.explain ? [] : undefined;
      const work: Work = { compared: 0 };
      const question = changed ? changeOne(changed, query) : query;
      const score = kept.scorer(question);
      const rerank = exact ? 0 : now.rerank;
      const wanted = Math.min(Math.max(k, rerank), count);

      let best: Hit[];
      let scored = 0;
      if (graph) {
        best = graph.search((id) => score(id, -1), Math.max(wanted, now.efSearch), work, steps).slice(0, wanted);
        scored = work.compared;
      } else {
        const top = new TopK(wanted);
        if (sorted) {
          const cells = sorted.nearest(question, now, work);
          steps?.push({ type: "cells", probed: cells });
          for (const cell of cells) scored += scoreCell(sorted.members(cell), cell, score, top);
        } else {
          scored = scoreAll(count, score, top);
        }
        work.compared += scored;
        best = top.sorted();
      }
      if (!exact) steps?.push({ type: "codes", scanned: scored });

      if (rerank > 0) {
        steps?.push({ type: "rerank", candidates: best.map((hit) => hit.id) });
        work.compared += best.length;
        const top = new TopK(Math.min(k, count));
        for (const { id } of best) top.offer(id, dot(query, 0, data, id * dim, dim));
        best = top.sorted();
      }
      return { hits: best, compared: work.compared, passages: scored, ...(steps && { steps }) };
    },

    anatomy: () => ({
      kind: "composed",
      plan: { ...plan },
      factory: inFaiss(plan, parts, settings, dim).factory,
      built: built.map((one) => ({ ...one })),
      cells: sorted && { nlist: sorted.cells, cellOf: sorted.cellOf.slice() },
      graph: graph && graph.anatomy(),
    }),
  };
}

function changeOne(changed: Changed, query: Float32Array): Float32Array {
  const question = new Float32Array(changed.dim);
  changed.apply(query, 0, question, 0);
  return question;
}

type Score = ReturnType<Kept["scorer"]>;

/** Scores the vectors of one cell, and returns how many there are. */
function scoreCell(members: Int32Array, cell: number, score: Score, top: TopK): number {
  for (let i = 0; i < members.length; i++) top.offer(members[i], score(members[i], cell));
  return members.length;
}

function scoreAll(count: number, score: Score, top: TopK): number {
  for (let id = 0; id < count; id++) top.offer(id, score(id, -1));
  return count;
}
