/**
 * The index lab as the pages use it: build indexes over your passages, search them, measure them, look inside them.
 *
 * None of this holds the page up. Each index is built in a worker of its own and lives there, with its own copy of
 * the vectors (about 1.5 MB for 1,000 passages). Where no worker can be had, the same work is done on the page's own
 * thread, and only the waiting is different.
 */

import { stopped, throwIfStopped, type Benchmark, type BenchmarkInput, type Run } from "./bench";
import { createEngine, type BuildInput, type Built, type Engine, type MadeUp, type Message, type Reply } from "./engine";
import type { Projection } from "./pca";
import { checkParams, fitParams, recipeFor, suggestedParams, type ParamProblem } from "./recipes";
import type { Anatomy, Hit, IndexKind, ParamSpec, Recipe, SearchOptions, SearchResult, Vectors } from "./types";

export type { Benchmark, Run } from "./bench";

/** `count` made-up vectors of `dim` numbers in `clusters` groups, the same ones every time for the same seed. */
export type MadeUpRequest = MadeUp & {
  /** How many questions to make up along with them. */
  questions: number;
};

export type BuildRequest = {
  kind: IndexKind;
  /** Build and search settings under their ParamSpec key. A missing one is suggested for these passages. */
  params?: Readonly<Record<string, number>>;
  /** The same vectors, settings and seed give the same index. */
  seed?: number;
};

/** An index that stands in the lab. `params` holds the build settings it ended up with. */
export type LabIndex = Built & {
  id: string;
  kind: IndexKind;
  seed: number;
  /** Its search settings, from the build request. A search or a benchmark goes by these where it brings none of its own. */
  settings: Readonly<Record<string, number>>;
};

export type BenchmarkRequest = Omit<BenchmarkInput, "settings"> & {
  /** Search settings under their ParamSpec key, in place of the index's own. */
  settings?: Readonly<Record<string, number>>;
};

/**
 * Every promise that fails does so with an Error whose message can be shown as it is. Work that was stopped, by its
 * own signal or because its index or the whole lab went away, fails with one named "AbortError", as a request does.
 *
 * What takes a while goes one at a time, in the order it was asked for, whichever lab it is asked of: `loadMadeUp`,
 * `project`, `trueHits`, `build` and `benchmark`. Two at once would slow each other down and spoil what is being timed.
 * The first progress, 0, says that the turn has come. Everything else is answered at once, and so is a build of the exact
 * scan over your passages, for which there is nothing to do.
 */
export interface Lab {
  /**
   * Whether it works on the page's own thread, because no worker could be had. Everything can be done there too, but the
   * page stands still while an index is built, so say that before a long build. Known once `load` or `loadMadeUp` is done.
   */
  readonly onPageThread: boolean;
  /**
   * Why it does, in words to show, where this browser has workers and the lab's own did not start: a fault of ours or of
   * the network, which loading the page again may put right. Null where none failed, and in a browser that has no workers.
   */
  readonly workerProblem: string | null;
  /**
   * The vectors to build over, until the next `load`. Indexes over earlier ones go. The lab reads these again for
   * every build, so leave them unchanged.
   */
  load(vectors: Vectors): Promise<void>;
  /**
   * In place of `load`: made-up vectors, for a stress test. Resolves with questions that lie near them. Every worker
   * makes the vectors for itself, so they never pass through the page. But every index holds all of them, and 100,000
   * of 384 numbers are 150 MB: drop an index once it is measured, before building the next. A second lab for this keeps
   * the indexes over your own passages.
   */
  loadMadeUp(request: MadeUpRequest, run?: Run): Promise<Vectors>;
  /**
   * The map of the vectors, with a point for each, the same every time. To put a question on it, call `placeOnMap`
   * (pca.ts) with it: that is a handful of sums, so it needs no worker. For 3,000 vectors of 384 numbers the map takes
   * about 0.4 s, for 100,000 about 8 s.
   */
  project(): Promise<Projection>;
  build(request: BuildRequest, run?: Run): Promise<LabIndex>;
  /**
   * The k passages an index finds nearest to a question. `options` holds search settings, in place of the index's own,
   * and `explain` to record the steps.
   */
  search(id: string, question: Float32Array, k: number, options?: SearchOptions): Promise<SearchResult>;
  /** For each question its true nearest k, best first. Longer than k where others are exactly as close as the k-th. */
  trueHits(questions: Vectors, k: number, run?: Run): Promise<Hit[][]>;
  /** Measures an index with questions and their true hits. */
  benchmark(id: string, request: BenchmarkRequest, run?: Run): Promise<Benchmark>;
  /** What was built, for drawing it. The arrays are yours to keep. */
  anatomy(id: string): Promise<Anatomy>;
  /** Lets go of an index, and stops whatever it is doing. */
  drop(id: string): void;
  /** Lets go of everything. The lab can be used again after another `load`. */
  close(): void;
}

/** Starts nothing until `load`, so it can be called anywhere, a render included. */
export function createLab(): Lab {
  return new BrowserLab();
}

/** `exact` is an exact scan of the vectors, there for the truth and the map. It can be asked once it is `ready`. */
type Loaded = { vectors: Vectors | MadeUp; exact: Host; ready: Promise<unknown> };
type Held = { host: Host; recipe: Recipe; index: LabIndex | null };

const NO_WORKER = "The part of this page that builds indexes in the background did not start. They are built on the page itself instead, "
  + "so it will not respond while a large one is built. Reloading the page may help.";

class BrowserLab implements Lab {
  onPageThread = false;
  workerProblem: string | null = null;
  private loaded: Loaded | null = null;
  /** By id, from the moment a build is asked for: `index` is there once it stands. */
  private readonly held = new Map<string, Held>();
  private made = 0;

  async load(vectors: Vectors): Promise<void> {
    this.close();
    if (vectors.count < 1) throw new Error("There are no passages to build an index over.");
    // A passage with a number missing would be in every index, and no search could ever find it.
    if (vectors.data.length < vectors.count * vectors.dim || vectors.data.some(Number.isNaN)) throw new Error("The vectors of your passages did not arrive whole. Load them again.");
    await this.take(vectors).ready;
  }

  async loadMadeUp({ questions, ...madeUp }: MadeUpRequest, run?: Run): Promise<Vectors> {
    this.close();
    if (![madeUp.count, madeUp.dim, madeUp.clusters].every((some) => Number.isInteger(some) && some >= 1)) {
      throw new Error("Made-up vectors need at least 1 vector, 1 number in each and 1 group.");
    }
    const { exact, ready } = this.take(madeUp, run);
    await ready;
    return exact.ask((engine) => engine.questionsNear({ count: questions, seed: madeUp.seed }));
  }

  async project(): Promise<Projection> {
    const { exact, ready } = this.passages();
    await ready;
    return inTurn(exact, (engine) => engine.project());
  }

  async build({ kind, params: chosen = {}, seed = 1 }: BuildRequest, run?: Run): Promise<LabIndex> {
    const { vectors } = this.passages();
    const recipe = recipeFor(kind);
    const settings = suggestedParams(recipe, vectors.count, vectors.dim, chosen);
    refuse(checkParams(recipe, settings, vectors.count, vectors.dim));
    const id = `index-${++this.made}`;
    const held: Held = { host: this.newHost(), recipe, index: null };
    this.held.set(id, held);
    try {
      const built = await buildIn(held.host, { kind, vectors, params: settings, seed }, run);
      held.index = { ...built, id, kind, seed, settings: searchSettings(recipe, { ...built, settings }) };
      return held.index;
    } catch (error) {
      this.drop(id); // ends its worker, which is what stops a build
      throw error;
    }
  }

  async search(id: string, question: Float32Array, k: number, { explain, ...chosen }: SearchOptions = {}): Promise<SearchResult> {
    const { host, recipe, index } = this.find(id);
    accept(question.length, index.dim, k);
    const options: SearchOptions = { ...searchSettings(recipe, index, chosen), explain };
    const query = question.slice();
    return host.ask((engine) => engine.search({ query, k, options }));
  }

  async trueHits(questions: Vectors, k: number, run?: Run): Promise<Hit[][]> {
    const { vectors, exact, ready } = this.passages();
    accept(questions.dim, vectors.dim, k);
    await ready;
    return inTurn(exact, (engine, turn) => {
      turn.onProgress?.(0);
      return engine.trueHits({ questions: copyOf(questions), k });
    }, run);
  }

  async benchmark(id: string, { questions, truth, k, settings: chosen = {} }: BenchmarkRequest, run?: Run): Promise<Benchmark> {
    const { host, recipe, index } = this.find(id);
    accept(questions.dim, index.dim, k);
    if (questions.count < 1) throw new Error("Choose at least one question to measure with.");
    if (truth.length !== questions.count || truth.some((hits) => hits.length < Math.min(k, index.count))) {
      throw new Error(`These are not the true nearest ${k} of these questions. Find them first.`);
    }
    const settings = searchSettings(recipe, index, chosen);
    return inTurn(host, (engine, turn) => engine.benchmark({ questions: copyOf(questions), truth, k, settings }, turn), run);
  }

  async anatomy(id: string): Promise<Anatomy> {
    return this.find(id).host.ask((engine) => engine.anatomy());
  }

  drop(id: string): void {
    this.held.get(id)?.host.end();
    this.held.delete(id);
  }

  close(): void {
    this.loaded?.exact.end();
    this.loaded = null;
    for (const id of this.held.keys()) this.drop(id);
  }

  private take(vectors: Vectors | MadeUp, run?: Run): Loaded {
    this.onPageThread = false;
    this.workerProblem = null;
    const exact = this.newHost();
    const ready = buildIn(exact, { kind: "flat", vectors, params: {}, seed: 0 }, run);
    this.loaded = { vectors, exact, ready };
    return this.loaded;
  }

  private newHost(): Host {
    return new Host((failed) => {
      this.onPageThread = true;
      if (failed) this.workerProblem = NO_WORKER;
    });
  }

  private passages(): Loaded {
    if (!this.loaded) throw new Error("Load your passages first.");
    return this.loaded;
  }

  private find(id: string) {
    const held = this.held.get(id);
    if (!held?.index) throw new Error("This index is no longer here. Build it again.");
    return { ...held, index: held.index };
  }
}

type Work<T> = (engine: Engine, run: Run) => Promise<T>;

/** Over once everything asked for so far, of any lab, is over. */
let turns: Promise<unknown> = Promise.resolve();

/** Has a host do something once everything asked for earlier is over. */
function inTurn<T>(host: Host, work: Work<T>, run?: Run): Promise<T> {
  const earlier = turns;
  const turn = host.ask(async (engine, inner) => {
    await earlier;
    throwIfStopped(inner.signal);
    return work(engine, inner);
  }, run);
  // One that is stopped while it waits makes way at once, but the next still waits for those before it.
  turns = turn.then(() => earlier, () => earlier);
  return turn;
}

/** Has a host build. There is nothing to do for the exact scan over vectors that are here, so it need not wait for its turn. */
function buildIn(host: Host, input: BuildInput, run?: Run): Promise<Built> {
  const work: Work<Built> = (engine, inner) => engine.build({ ...input, vectors: toSend(input.vectors) }, inner);
  return input.kind === "flat" && "data" in input.vectors ? host.ask(work, run) : inTurn(host, work, run);
}

/** An engine and the life of it. */
class Host {
  private readonly life = new AbortController();
  private readonly engine: Promise<Engine>;

  /** `withoutWorker` is called if its engine has to run on this thread. `failed`: this browser has workers, but this one did not start. */
  constructor(withoutWorker: (failed: boolean) => void) {
    this.engine = startEngine(this.life.signal, withoutWorker);
  }

  /** Has the engine do something. Whoever asks hears at once when it is stopped, by their own signal or because this has ended. */
  ask<T>(work: Work<T>, { onProgress, signal }: Run = {}): Promise<T> {
    const stop = new AbortController();
    const ends = signal ? [this.life.signal, signal] : [this.life.signal];
    return new Promise<T>((resolve, reject) => {
      const giveUp = () => {
        stop.abort();
        reject(stopped());
      };
      for (const end of ends) end.addEventListener("abort", giveUp);
      if (ends.some((end) => end.aborted)) giveUp();
      const run: Run = { signal: stop.signal, onProgress: (done) => { if (!stop.signal.aborted) onProgress?.(done); } };
      this.engine
        .then((engine) => {
          throwIfStopped(stop.signal);
          return work(engine, run);
        })
        .then(resolve, (error: unknown) => reject(inPlainWords(error)))
        .finally(() => { for (const end of ends) end.removeEventListener("abort", giveUp); });
    });
  }

  /** Stops whatever it is doing there and then. */
  end(): void {
    this.life.abort();
  }
}

/** An engine in a worker of its own, or on this thread where no worker can be made or its script does not load. */
function startEngine(life: AbortSignal, withoutWorker: (failed: boolean) => void): Promise<Engine> {
  const onThisThread = (failed: boolean) => {
    withoutWorker(failed);
    return createEngine();
  };
  if (typeof Worker === "undefined") return Promise.resolve(onThisThread(false));
  // The page says that it did not start (`workerProblem`), and the console why.
  const failed = (why: unknown) => {
    console.warn("The index lab works on the page's own thread, because its worker did not start.", why);
    return onThisThread(true);
  };
  let worker: Worker;
  try {
    worker = new Worker(new URL("./worker.ts", import.meta.url));
  } catch (error) {
    return Promise.resolve(failed(error));
  }
  life.addEventListener("abort", () => worker.terminate());
  return new Promise((resolve) => {
    worker.onmessage = () => resolve(engineIn(worker));
    worker.onerror = (event) => {
      worker.terminate();
      resolve(failed(event));
    };
  });
}

/** The engine in a worker, as seen from here: each piece of work is a message out, and a message back when it is done. */
function engineIn(worker: Worker): Engine {
  const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress: Run["onProgress"] }>();
  let made = 0;
  let brokeDown: Error | null = null;
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const call = calls.get(data.call);
    if (!call) return;
    if ("progress" in data) return call.onProgress?.(data.progress);
    calls.delete(data.call);
    if ("error" in data) call.reject(new Error(data.error));
    else if ("value" in data) call.resolve(data.value);
  };
  // What it held is lost, so it is of no more use: whoever asks it for anything from now on hears that too.
  worker.onerror = worker.onmessageerror = () => {
    brokeDown = new Error("its worker stopped. Build the index again, or reload the page");
    worker.terminate();
    for (const call of calls.values()) call.reject(brokeDown);
    calls.clear();
  };
  /** `moved` goes over without being copied, so it has to be a copy that nobody else uses. */
  function send<T>(work: keyof Engine, input: unknown, { onProgress, signal }: Run = {}, moved?: Float32Array): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (brokeDown) return reject(brokeDown);
      const call = ++made;
      const post = (message: Message, moves: Transferable[] = []) => worker.postMessage(message, moves);
      post({ call, work, input }, moved && [moved.buffer as ArrayBuffer]);
      calls.set(call, { resolve: resolve as (value: unknown) => void, reject, onProgress });
      signal?.addEventListener("abort", () => post({ call, stop: true }));
    });
  }
  return {
    build: (input, run) => send("build", input, run, "data" in input.vectors ? input.vectors.data : undefined),
    search: (input) => send("search", input, {}, input.query),
    trueHits: (input) => send("trueHits", input, {}, input.questions.data),
    benchmark: (input, run) => send("benchmark", input, run, input.questions.data),
    anatomy: () => send("anatomy", null),
    project: () => send("project", null),
    questionsNear: (input) => send("questionsNear", input),
  };
}

/** A copy to give away. The page goes on using its own, which may be a window on something much larger. */
const copyOf = ({ data, dim, count }: Vectors): Vectors => ({ data: data.slice(0, count * dim), dim, count });

/** What an engine needs to build over these vectors. Made-up ones it makes for itself. */
const toSend = (vectors: Vectors | MadeUp) => ("data" in vectors ? copyOf(vectors) : vectors);

/** The build settings, or the search settings, out of settings of both kinds. */
function only(when: ParamSpec["when"], { params }: Recipe, settings: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(params.filter((spec) => spec.when === when && spec.key in settings).map(({ key }) => [key, settings[key]]));
}

/**
 * The search settings to use for an index: the chosen ones, and its own for the rest, lowered where it turned out with
 * fewer cells than were asked for. Build settings among the chosen ones are left out: those were fixed when it was built.
 */
function searchSettings(recipe: Recipe, index: Pick<LabIndex, "params" | "settings" | "count" | "dim">, chosen: SearchOptions = {}): Record<string, number> {
  const { count, dim } = index;
  const fixed = only("build", recipe, index.params);
  const settings = fitParams(recipe, count, dim, { ...(chosen as Record<string, number>), ...fixed }, index.settings);
  refuse(checkParams(recipe, settings, count, dim).filter(({ key }) => !(key in fixed)));
  return only("search", recipe, settings);
}

function refuse(problems: ParamProblem[]): void {
  if (problems.length) throw new Error(problems.map((problem) => problem.message).join(" "));
}

function accept(numbers: number, dim: number, k: number): void {
  if (numbers !== dim) throw new Error(`This question has ${numbers} numbers and your passages have ${dim}. Both must come from the same embedding model.`);
  if (!Number.isInteger(k) || k < 1) throw new Error("Ask for at least 1 passage.");
}

function inPlainWords(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/allocation|memory/i.test(message)) return new Error("This device does not have enough memory for that. Try fewer passages or smaller settings.");
  return new Error(`The lab could not finish this: ${message.replace(/\.$/, "")}.`);
}
