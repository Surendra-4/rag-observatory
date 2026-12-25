/**
 * Measures the indexes for the post "Which index should you build?".
 *
 * The fourteen kinds of the index lab are built over the same passages in six sizes, with the settings the lab suggests
 * for each size, and asked the same questions. What is measured is what the Indexes room shows: the share of the true
 * nearest ten that is found, the time and the comparisons for a question, the memory beside the vectors, and the time to
 * build. Then the search setting of each is raised until it finds enough, because indexes can only be held against each
 * other by their time when they find as much.
 *
 * Two threads on one core slow each other down, and no clock can take that out again. So all the indexes of a size are
 * built first, a few at a time, and then timed one after the other, each when the machine has little else to do. Where no
 * such moment came, the time is marked as taken in a crowd, and can be taken again by itself.
 *
 * From the repository's root, with a FOLDER for the vectors:
 *
 *   python scripts/findings/which_index_vectors.py FOLDER
 *   frontend/node_modules/.bin/esbuild scripts/findings/which-index.ts --bundle --platform=node --format=esm \
 *     --tsconfig=frontend/tsconfig.json --outfile=FOLDER/which-index.mjs
 *   node FOLDER/which-index.mjs FOLDER frontend/src/content/findings/which-index.json [times KIND... | write]
 *
 * It needs about 6 GB of memory. The same vectors give the same shares and comparisons every time. The times are those of
 * the machine it runs on. All that was measured is kept in FOLDER/measured.json. With `times` it reads that file, builds
 * only the indexes again that have a time from a crowd, and replaces only their times. A kind that is named after it, such
 * as `trees`, is measured anew in every size: for when only its code was changed. With `write` it measures nothing, and
 * writes the results from that file.
 */

import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { formatShare } from "@/lib/utils/format";
import { indexName, indexTerm } from "@/components/charts/indexKinds";
import { bestTrade, ENOUGH } from "@/components/charts/trade";
import type { Made, Results, Series } from "@/lib/findings/types";
import { benchmark, trueNearest } from "@/lib/lab/bench";
import { recallOver } from "@/lib/lab/metrics";
import { checkParams, EVERY_RECIPE, fitParams, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { Hit, IndexKind, ParamSpec, Recipe, Vectors } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";

const DIM = 384;
const SIZES = [300, 1_000, 3_000, 10_000, 30_000, 100_000] as const;
const LARGEST = SIZES[SIZES.length - 1];
/** About as many as a person's own files make. */
const FEW = SIZES[2];
/** The largest size that leaves passages over, to be asked in the place of questions. */
const ASKED = SIZES[SIZES.length - 2];
/** Here only the exact scan is measured, to see where it passes `SLOW` milliseconds. */
const SCANNED = [15_000, 20_000, 25_000] as const;
const SLOW = 10;
const NEAREST = 10;
const SEED = 1;
/** Passages that are not stored, asked in the place of questions where there are any. */
const HELD = 100;
/** So many indexes are built at once. Fewer leave the machine quieter. */
const BUILDERS = Number(process.env.FINDINGS_PROCESSES) || 4;
/** A time is taken when no more than this share of the processors is busy, mine included, */
const QUIET = 0.5;
/** and after waiting so many minutes for such moments at one size, as it comes: it is then marked as taken in a crowd. */
const PATIENCE = 8;

type Settings = Readonly<Record<string, number>>;

/** The search setting that makes a kind find more and take longer, the least of it that is tried, and what moves with it. */
const RAISED: Readonly<Partial<Record<IndexKind, { key: string; from: number; with?: (value: number) => Settings }>>> = {
  ivf: { key: "nprobe", from: 1 },
  trees: { key: "search_k", from: 100 },
  imi: { key: "nprobe", from: 10 },
  // The graph of centres has to keep more of them than there are cells to search.
  ivfhnsw: { key: "nprobe", from: 1, with: (cells) => ({ quantizer_efSearch: Math.ceil(1.5 * cells) }) },
  hnsw: { key: "efSearch", from: 10 },
  sq: { key: "rerank", from: 0 },
  pq: { key: "rerank", from: 0 },
  opq: { key: "rerank", from: 0 },
  lsh: { key: "rerank", from: 0 },
  ivfpq: { key: "nprobe", from: 1 },
  // Whatever the graph keeps is checked again.
  hnswpq: { key: "rerank", from: 10, with: (kept) => ({ efSearch: kept }) },
  opqivfpq: { key: "nprobe", from: 1 },
  custom: { key: "nprobe", from: 1 },
};

/** The kinds in the chart of what is found in which time, beside the exact scan. No more lines than these can be told apart. */
const CHARTED: readonly IndexKind[] = ["ivf", "hnsw", "pq", "ivfpq"];
/** And in the chart by size, which has to have the one that turned out to be the fastest. */
const BY_SIZE: readonly IndexKind[] = ["ivf", "hnsw", "pq", "hnswpq"];
/** A line of the chart ends where nearly everything is found: after that a kind only gets slower. */
const NEARLY_ALL = 0.995;

// ------------------------------------------------------------------------------------------------ one index, in its own thread

/** What a thread is given. The truth is the true nearest of each question, and of each passage that is not stored. */
type Job = {
  folder: string;
  kind: IndexKind;
  count: number;
  truth: Hit[][];
  heldTruth: Hit[][] | null;
  /** What was measured of it before, when only its times are to be taken again. */
  earlier?: Row;
};

type Outcome = {
  settings: Settings;
  found: number;
  /** The standard error of that share: it is an average over some questions, and others would have given another. */
  error: number;
  ms: number;
  compared: number;
  /** The share of the processors that were busy while the time was taken. */
  busy: number;
};

/** One kind of index over so many passages. */
type Row = {
  count: number;
  kind: IndexKind;
  bytes: number;
  buildMs: number;
  /** The share of the processors that were busy while it was built. */
  buildBusy: number;
  /** With the search settings that the lab suggests. */
  suggested: Outcome;
  /** With the least of its search setting that finds enough, of those tried. Null where none does. */
  enough: Outcome | null;
  /** The share found when the full vectors are not kept, so that nothing is checked again. Null where nothing is. */
  alone: number | null;
  /** The share found as suggested, asked with passages that are not stored. Null where all of them are. */
  byPassages: number | null;
  /** Along its search setting, from half of the true nearest up. Empty where it is not in the chart. */
  curve: Outcome[];
};

/** What the processors have done since the machine was started: how long they were busy, and how long they were there. */
function worked(): { busy: number; all: number; at: number } {
  const times = cpus().map(({ times: { idle, ...busy } }) => ({ idle, busy: Object.values(busy).reduce((sum, one) => sum + one, 0) }));
  const sum = times.reduce((sum, { idle, busy }) => ({ busy: sum.busy + busy, all: sum.all + busy + idle }), { busy: 0, all: 0 });
  return { ...sum, at: performance.now() };
}

/** The share of the processors that were busy since then, and for a tenth of a second at least: they are counted in steps. */
async function busySince(before: ReturnType<typeof worked>): Promise<number> {
  await sleep(Math.max(0, before.at + 100 - performance.now()));
  const now = worked();
  return (now.busy - before.busy) / (now.all - before.all);
}

/** Waits until the machine has been quiet for half a second, or until that moment. */
async function quiet(until: number): Promise<void> {
  while (Date.now() < until) {
    const before = worked();
    await sleep(500);
    if ((await busySince(before)) <= QUIET) return;
  }
}

/**
 * A clock, in milliseconds, that stands still while this thread waits for a processor because the machine has other work.
 * So a time is about what it would be if the machine did nothing else. Linux counts the waiting exactly. It also counts
 * how long a thread has run, but brings that up to date only about once a millisecond, and many searches are shorter.
 */
function ownClock(): () => number {
  const file = openSync("/proc/thread-self/schedstat", "r");
  const text = Buffer.alloc(64);
  return () => {
    for (;;) {
      const now = performance.now();
      // "ran waited turns", the first two in billionths of a second.
      const waited = Number(text.toString("latin1", 0, readSync(file, text, 0, text.length, 0)).split(" ")[1]) / 1e6;
      // Where the thread had to wait between the two readings, they do not belong together.
      if (performance.now() - now < 0.1) return now - waited;
    }
  };
}

/** An index that has been built and asked. What is left is to take its times, and to wait for quiet moments no longer than until then. */
type Ready = (until: number) => Promise<Row>;

/** Runs in a thread of its own, as an index of the lab does. */
async function build({ folder, kind, count, truth, heldTruth, earlier }: Job): Promise<Ready> {
  const clock = ownClock();
  const passages = vectorsIn(join(folder, "passages.f32"));
  const questions = vectorsIn(join(folder, "questions.f32"));
  const held = heldIn(passages);
  const stored: Vectors = { data: passages.data.slice(0, count * DIM), dim: DIM, count };
  const recipe = recipeFor(kind);
  const suggested = suggestedParams(recipe, count, DIM);

  const before = worked();
  const started = clock();
  const index = recipe.build(stored, suggested, SEED);
  const now = { buildMs: clock() - started, buildBusy: await busySince(before) };
  const { buildMs, buildBusy } = earlier && earlier.buildBusy <= now.buildBusy ? earlier : now;

  const built = only("build", recipe, index.params);
  /** The search settings, as the lab puts them together: these, and the suggested ones for the rest. */
  const searchWith = (own: Settings = {}) => only("search", recipe, fitParams(recipe, count, DIM, { ...own, ...built }, suggested));
  const foundBy = (asked: Vectors, right: Hit[][], settings: Settings): number =>
    recallOver(Array.from({ length: asked.count }, (_, q) => index.search(row(asked, q), NEAREST, settings).hits), right, NEAREST).average;

  /** The settings to be timed along the search setting that is raised, and what else is known without a clock. */
  const explore = () => {
    const raised = RAISED[kind];
    if (!raised) return { curve: [], enough: searchWith(), alone: null, byPassages: null };
    const spec = recipe.params.find(({ key }) => key === raised.key);
    if (!spec) throw new Error(`${recipe.name} has no setting called “${raised.key}”.`);
    const charted = count === LARGEST && CHARTED.includes(kind);
    const tried: { settings: Settings; found: number }[] = [];
    for (const value of rising(spec, raised.from)) {
      const own = { [raised.key]: value, ...raised.with?.(value) };
      if (checkParams(recipe, { ...built, ...own }, count, DIM).length) break;
      const settings = searchWith(own);
      const found = foundBy(questions, truth, settings);
      tried.push({ settings, found });
      if (found >= (charted ? NEARLY_ALL : ENOUGH) - 1e-9) break;
    }
    const least = tried.find(({ found }) => found >= ENOUGH - 1e-9);
    // Every third value is far enough from the next to be seen, counted from the last, which ends the line.
    const shown = charted ? tried.filter((one, i) => one.found >= 0.5 && ((tried.length - 1 - i) % 3 === 0 || one === least)) : [];
    return {
      curve: shown.map(({ settings }) => settings),
      enough: least?.settings ?? null,
      alone: "rerank" in searchWith() ? foundBy(questions, truth, searchWith({ rerank: 0 })) : null,
      byPassages: heldTruth ? foundBy(held, heldTruth, searchWith()) : null,
    };
  };
  const plan = earlier
    ? { ...earlier, curve: earlier.curve.map(({ settings }) => settings), enough: earlier.enough?.settings ?? null }
    : explore();

  return async (until) => {
    const taken: Outcome[] = [];
    /** Takes a time, and again until it was a quiet moment. One from a quiet moment stays as it is. The same settings are timed once. */
    const timed = async (settings: Settings, before?: Outcome | null): Promise<Outcome> => {
      let best = taken.find((one) => same(one.settings, settings)) ?? before ?? null;
      while (!best || (best.busy > QUIET && Date.now() < until)) {
        await quiet(until);
        const start = worked();
        const { recall, recallPerQuestion, time, compared } = await benchmark(index, { questions, truth, k: NEAREST, settings }, {}, clock);
        const busy = await busySince(start);
        if (best && (best.found !== recall || best.compared !== compared)) throw new Error(`${kind} at ${count} no longer finds what it found: measure all of it again.`);
        if (best && best.busy <= busy) continue;
        const variance = recallPerQuestion.reduce((sum, one) => sum + (one - recall) ** 2, 0) / (questions.count - 1);
        best = { settings, found: recall, error: Math.sqrt(variance / questions.count), ms: time.median, compared, busy };
      }
      taken.push(best);
      return best;
    };
    const usual = await timed(searchWith(), earlier?.suggested);
    const curve: Outcome[] = [];
    for (const [i, settings] of plan.curve.entries()) curve.push(await timed(settings, earlier?.curve[i]));
    const enough = plan.enough && (await timed(plan.enough, earlier?.enough));
    return { count, kind, bytes: index.bytes, buildMs, buildBusy, suggested: usual, enough, alone: plan.alone, byPassages: plan.byPassages, curve };
  };
}

/** The build settings, or the search settings, among these. */
function only(when: ParamSpec["when"], { params }: Recipe, settings: Settings): Settings {
  return Object.fromEntries(params.filter((spec) => spec.when === when && spec.key in settings).map(({ key }) => [key, settings[key]]));
}

const same = (one: Settings, other: Settings): boolean => JSON.stringify(one) === JSON.stringify(other);

/** Values of a setting, each about a fifth above the last, as its steps allow. */
function* rising({ min, max, step }: ParamSpec, from: number): Generator<number> {
  for (let value = from; value <= max; value = Math.max(value + step, min + Math.round((1.2 * value - min) / step) * step)) yield value;
}

// ------------------------------------------------------------------------------------------------ all of them

type Measured = {
  on: string;
  commit: string;
  machine: string;
  seconds: number;
  questions: number;
  data: Made["data"];
  /** At the sizes of `SCANNED`, only the exact scan. */
  rows: Row[];
};

/** The times of a row that the results show, each once. Of the builds these are only the ones at the largest size. */
function timesOf({ count, kind, suggested, enough, curve, buildMs, buildBusy }: Row): { of: string; ms: number; busy: number }[] {
  const searches = [suggested, ...(enough ? [enough] : []), ...curve];
  return [
    ...searches
      .filter(({ settings }, i) => searches.findIndex((one) => same(one.settings, settings)) === i)
      .map(({ found, ms, busy }) => ({ of: `a search that finds ${formatShare(found)}`, ms, busy })),
    ...(count === LARGEST && kind !== "flat" ? [{ of: "building", ms: buildMs, busy: buildBusy }] : []),
  ];
}

const fromACrowd = (one: Row): boolean => timesOf(one).some(({ busy }) => busy > QUIET);

/** Measures everything, or where there is something `earlier`, takes the times again that are from a crowd. Each size is saved as it is done. */
async function measure(folder: string, save: (measured: Measured) => void, earlier?: Measured): Promise<Measured> {
  const started = Date.now();
  const tell = (what: string) => {
    const { user, system } = process.cpuUsage(); // of all threads
    console.log(`${((Date.now() - started) / 1000).toFixed(0).padStart(5)} s, ${((user + system) / 6e7).toFixed(1)} min of processor time: ${what}`);
  };
  const passages = vectorsIn(join(folder, "passages.f32"));
  const questions = vectorsIn(join(folder, "questions.f32"));
  const nearestIn = (stored: Vectors, asked: Vectors): Hit[][] => {
    const exact = recipeFor("flat").build(stored, {}, SEED);
    return Array.from({ length: asked.count }, (_, q) => trueNearest(exact, row(asked, q), NEAREST));
  };
  const measured: Measured = earlier ?? {
    on: today(),
    commit: commitOf("frontend/src/lib/lab"),
    machine: `${cpus()[0].model}, ${cpus().length} virtual processors, Node ${process.version}`,
    seconds: 0,
    questions: questions.count,
    data: JSON.parse(readFileSync(join(folder, "data.json"), "utf8")) as Made["data"],
    rows: [],
  };
  const secondsBefore = measured.seconds;

  for (const count of [...SIZES, ...SCANNED].sort((a, b) => b - a)) {
    const kinds = isMeasured(count) ? EVERY_RECIPE.map(({ kind }) => kind) : (["flat"] as const);
    const those = kinds.flatMap((kind) => {
      const before = earlier?.rows.find((row) => row.count === count && row.kind === kind);
      return before && !fromACrowd(before) ? [] : [{ kind, earlier: before }];
    });
    if (!those.length) continue;
    [measured.on, measured.commit] = [today(), commitOf("frontend/src/lib/lab")];
    const stored: Vectors = { data: passages.data.subarray(0, count * DIM), dim: DIM, count };
    const truth = nearestIn(stored, questions);
    const heldTruth = those.some(({ earlier }) => !earlier) && count + HELD <= passages.count ? nearestIn(stored, heldIn(passages)) : null;
    const threads = new Map<IndexKind, Worker>();
    // Taken from its end: the slowest to build, or while that is not known, what is put together from several parts.
    const waiting = [...those].sort((a, b) => (a.earlier?.buildMs ?? 0) - (b.earlier?.buildMs ?? 0));
    await Promise.all(Array.from({ length: BUILDERS }, async () => {
      for (let one = waiting.pop(); one; one = waiting.pop()) {
        const job: Job = { folder, count, truth, heldTruth, ...one };
        const thread = new Worker(new URL(import.meta.url), { workerData: job });
        threads.set(one.kind, thread);
        await once(thread, "message");
        tell(`${count} ${one.kind} is built`);
      }
    }));
    const until = Date.now() + PATIENCE * 60_000;
    for (const { kind } of those) {
      const thread = threads.get(kind);
      if (!thread) throw new Error(`${kind} was not built at ${count}`);
      thread.postMessage(until);
      const [one] = (await once(thread, "message")) as [Row];
      await thread.terminate();
      const at = measured.rows.findIndex((row) => row.count === count && row.kind === kind);
      measured.rows.splice(at < 0 ? measured.rows.length : at, at < 0 ? 0 : 1, one);
      tell(`${count} ${kind} ${JSON.stringify(one)}`);
    }
    measured.seconds = secondsBefore + Math.round((Date.now() - started) / 1000);
    save(measured);
  }
  tell(`done, with ${measured.rows.filter(fromACrowd).length} of ${measured.rows.length} indexes still timed in a crowd`);
  return measured;
}

/** Whether every kind is built at this size, and not only the exact scan. */
const isMeasured = (count: number): boolean => (SIZES as readonly number[]).includes(count);

function vectorsIn(file: string): Vectors {
  const data = new Float32Array(new Uint8Array(readFileSync(file)).buffer);
  return { data, dim: DIM, count: data.length / DIM };
}

/** The last passages, which every size but the largest leaves out. */
const heldIn = ({ data, count }: Vectors): Vectors => ({ data: data.subarray((count - HELD) * DIM), dim: DIM, count: HELD });

/** The commit whose code was measured, or that it was not committed. */
function commitOf(folder: string): string {
  try {
    const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (!git("status", "--porcelain", "--", folder)) return git("rev-parse", "HEAD");
  } catch {
    // A copy of the repository without its history.
  }
  return `uncommitted, ${today()}`;
}

const today = (): string => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------------------------------------------ the results

function resultsOf({ rows: kept, ...measured }: Measured): Results {
  // Where the suggested settings are also the least that find enough, that is one search and has one time.
  const rows = kept.map((row) => (row.enough && same(row.enough.settings, row.suggested.settings) ? { ...row, enough: row.suggested } : row));
  const times = rows.flatMap((row) => timesOf(row).map((time) => ({ ...time, kind: row.kind, count: row.count })));
  const crowded = times.filter(({ busy }) => busy > QUIET);
  const of = (kind: IndexKind, count: number = LARGEST): Row => {
    const one = rows.find((row) => row.kind === kind && row.count === count);
    if (!one) throw new Error(`${kind} was not measured at ${count}`);
    return one;
  };
  const scanMs = (count: number) => of("flat", count).suggested.ms;
  /** How many passages the exact scan gets through in that time, read off the line between the sizes on either side. */
  const passagesIn = (ms: number): number => {
    const scans = [...SIZES, ...SCANNED].map((count) => ({ count, ms: scanMs(count) })).sort((a, b) => a.count - b.count);
    const after = scans.findIndex((scan) => scan.ms >= ms);
    if (after < 1) throw new Error(`the exact scan does not pass ${ms} ms between the sizes that were measured`);
    const [below, above] = [scans[after - 1], scans[after]];
    return below.count + ((ms - below.ms) / (above.ms - below.ms)) * (above.count - below.count);
  };
  /** The best trade of a size by the site's own rule, each kind with its setting raised as far as it needs. */
  const bestAt = (count: number): Row & { enough: Outcome } => {
    const enough = rows.filter((row): row is Row & { enough: Outcome } => row.count === count && row.enough !== null);
    const best = bestTrade(enough.map(({ kind, enough: { found, ms } }) => ({ id: kind, kind, name: indexName(kind), recall: found, ms })));
    return enough.find((row) => row.kind === best?.kind) ?? enough[0];
  };
  /** What the sentences say of one kind at the largest size, each fact under its name with this in front. */
  const about = (name: string, kind: IndexKind): Results["facts"] => {
    const { suggested, enough, bytes, buildMs } = of(kind);
    if (!enough) throw new Error(`${kind} does not find ${formatShare(ENOUGH)} at ${LARGEST}`);
    return {
      [`${name}_found`]: suggested.found, [`${name}_ms`]: enough.ms, [`${name}_times`]: scanMs(LARGEST) / enough.ms,
      [`${name}_bytes`]: bytes, [`${name}_build`]: buildMs / 1000,
    };
  };
  const byPassages = (kind: IndexKind): number => {
    const share = of(kind, ASKED).byPassages;
    if (share === null) throw new Error(`${kind} was not asked with passages at ${ASKED}`);
    return share;
  };
  const largest = EVERY_RECIPE.map(({ kind }) => of(kind));
  const best = bestAt(LARGEST);
  const line = (kind: IndexKind, points: Series["points"]): Series => ({ name: indexName(kind), term: indexTerm(kind), points });

  return {
    made: {
      script: "scripts/findings/which-index.ts",
      on: measured.on,
      commit: measured.commit,
      seconds: measured.seconds,
      data: measured.data,
      models: { embedding: "sentence-transformers/all-MiniLM-L6-v2" },
      settings: { nearest: NEAREST, seed: SEED, enough: ENOUGH, "build settings": "as the lab suggests for each size" },
      machine: `${measured.machine}, shared with other programs`,
    },
    facts: {
      fewest: SIZES[0], most: LARGEST, questions: measured.questions, enough: ENOUGH, slow_ms: SLOW,
      passes_slow: Number(passagesIn(SLOW).toPrecision(2)),
      // In points, and in 95 of 100 cases no more than this.
      margin: Math.round(196 * Math.max(...rows.map(({ suggested }) => suggested.error))),
      quiet: QUIET, times: times.length, crowded: crowded.length,
      few: FEW, few_ms: scanMs(FEW), most_ms: scanMs(LARGEST), most_a_second: Math.round(1000 / scanMs(LARGEST)),
      vectors_bytes: LARGEST * DIM * 4, dim: DIM,
      kinds: EVERY_RECIPE.length, kinds_enough: largest.filter(({ kind, suggested }) => kind !== "flat" && suggested.found >= ENOUGH - 1e-9).length,
      best: indexName(best.kind), best_term: indexTerm(best.kind), ...about("best", best.kind),
      ...about("graph", "hnsw"), graph_compared: of("hnsw").enough?.compared ?? LARGEST,
      ...about("clusters", "ivf"), ...about("rounded", "sq"), ...about("codes", "pq"), ...about("signatures", "lsh"),
      asked: ASKED, asked_typed: of("ivf", ASKED).suggested.found, asked_passages: byPassages("ivf"),
    },
    sweeps: {
      sizes: {
        title: `Time to find ${formatShare(ENOUGH)} of the true nearest ten`,
        x: { label: "Passages", unit: "count", log: true },
        y: { label: "Time per question", unit: "ms", log: true },
        series: (["flat", ...BY_SIZE] as const).map((kind) => line(kind, SIZES.flatMap((count) => {
          const { enough } = of(kind, count);
          return enough ? [{ x: count, y: enough.ms }] : [];
        }))),
      },
      curve: {
        title: `What an index finds, and how long it takes, over ${LARGEST.toLocaleString("en-US")} passages`,
        x: { label: "Time per question", unit: "ms", log: true },
        y: { label: "Share of the true nearest ten found", unit: "share" },
        series: (["flat", ...CHARTED] as const).map((kind) => {
          const { suggested, curve } = of(kind);
          return line(kind, (curve.length ? curve : [suggested]).map(({ ms, found }) => ({ x: ms, y: found })));
        }),
      },
    },
    bars: {},
    tables: {
      sizes: {
        title: `The fastest index that finds ${formatShare(ENOUGH)}, by size`,
        columns: [
          { key: "passages", label: "Passages", unit: "count" },
          { key: "scan", label: "Exact scan", unit: "ms" },
          { key: "best", label: "Fastest", unit: "text" },
          { key: "ms", label: "Its time", unit: "ms" },
          { key: "times", label: "As fast as the scan", unit: "times" },
        ],
        rows: SIZES.map((count) => {
          const best = bestAt(count);
          return { passages: count, scan: scanMs(count), best: indexName(best.kind), ms: best.enough.ms, times: scanMs(count) / best.enough.ms };
        }),
      },
      all: {
        title: `All of them over ${LARGEST.toLocaleString("en-US")} passages`,
        columns: [
          { key: "index", label: "Index", unit: "text" },
          // As many as a phone can show. The rows hold two more: the time as suggested, and how many passages were compared.
          { key: "found", label: "Found", unit: "share" },
          { key: "enough", label: `Time to find ${formatShare(ENOUGH)}`, unit: "ms" },
          { key: "bytes", label: "Added memory", unit: "bytes" },
          { key: "build", label: "Build time", unit: "s" },
        ],
        rows: largest.map(({ kind, suggested, enough, bytes, buildMs }) => ({
          index: `${indexName(kind)} (${indexTerm(kind)})`,
          found: suggested.found, ms: suggested.ms, enough: enough ? enough.ms : "not reached",
          compared: suggested.compared, bytes, build: buildMs / 1000,
        })),
      },
      ...(crowded.length > 0 && {
        crowded: {
          title: `Times taken while more than ${formatShare(QUIET)} of the processors were busy`,
          columns: [
            { key: "index", label: "Index", unit: "text" },
            { key: "passages", label: "Passages", unit: "count" },
            { key: "of", label: "The time of", unit: "text" },
            { key: "ms", label: "Time", unit: "ms" },
            { key: "busy", label: "Processors busy", unit: "share" },
          ],
          rows: crowded.map(({ kind, count, of, ms, busy }) => ({ index: indexName(kind), passages: count, of, ms, busy })),
        },
      }),
    },
  };
}

// ------------------------------------------------------------------------------------------------

if (isMainThread) {
  const [folder, out, mode, ...anew] = process.argv.slice(2);
  if (!folder || !out || (mode && mode !== "times" && mode !== "write") || !anew.every((kind) => mode === "times" && EVERY_RECIPE.some((one) => one.kind === kind))) {
    throw new Error("usage: node which-index.mjs FOLDER OUT.json [times KIND... | write]");
  }
  const file = join(folder, "measured.json");
  const save = (measured: Measured) => writeFileSync(file, JSON.stringify(measured));
  const earlier = mode ? (JSON.parse(readFileSync(file, "utf8")) as Measured) : undefined;
  if (earlier) earlier.rows = earlier.rows.filter(({ kind }) => !anew.includes(kind));
  const measured = mode === "write" && earlier ? earlier : await measure(folder, save, earlier);
  // Five figures are more than any of these is exact to.
  writeFileSync(out, `${JSON.stringify(resultsOf(measured), (_, value: unknown) => (typeof value === "number" ? Number(value.toPrecision(5)) : value), 1)}\n`);
} else {
  const ready = await build(workerData as Job);
  parentPort?.on("message", async (until: number) => parentPort?.postMessage(await ready(until)));
  parentPort?.postMessage("built");
}
