import { act } from "@testing-library/react";
import type { Benchmark, BenchmarkRequest, BuildRequest, Lab, LabIndex, MadeUpRequest, Run } from "@/lib/lab/client";
import type { BasicKind, Hit, Vectors } from "@/lib/lab/types";

/** What comes of each kind; `ms` is what a question takes. No two measures put them in the same order. A test can change them before a benchmark ends. */
type Outcome = { recall: number; ms: number; compared: number; buildMs: number; bytes: number };

const OUTCOMES: Readonly<Record<BasicKind, Outcome>> = {
  flat: { recall: 1, ms: 10, compared: 20_000, buildMs: 0, bytes: 0 },
  ivf: { recall: 0.974, ms: 1.25, compared: 2140, buildMs: 6100, bytes: 297_000 },
  hnsw: { recall: 0.998, ms: 0.8, compared: 1040, buildMs: 29_400, bytes: 2_744_000 },
  pq: { recall: 0.996, ms: 2, compared: 20_100, buildMs: 24_600, bytes: 1_353_000 },
  ivfpq: { recall: 0.962, ms: 0.5, compared: 2240, buildMs: 21_300, bytes: 1_650_000 },
};

type Piece = { run: Run | undefined; go: () => void; fail: (error: Error) => void };

/** Everything that follows from it has happened. */
const settle = async (first: () => void) => {
  await act(async () => {
    first();
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
};

/** A lab that does one piece of work after the other, each when the test says so. */
export class HeldLab implements Lab {
  onPageThread = false;
  workerProblem = null;
  /** All it was asked for, in order: "make 20000", "truth", "build ivf", "measure ivf", "drop ivf", "close". */
  readonly did: string[] = [];
  readonly outcomes = { ...OUTCOMES };
  madeUp: MadeUpRequest | null = null;
  readonly builds: BuildRequest[] = [];
  readonly benchmarks: BenchmarkRequest[] = [];
  private readonly open: Piece[] = [];
  private closed = false;

  loadMadeUp(request: MadeUpRequest, run?: Run): Promise<Vectors> {
    this.madeUp = request;
    return this.piece(`make ${request.count}`, () => ({ count: request.questions, dim: request.dim, data: new Float32Array(0) }), run);
  }

  trueHits(_questions: Vectors, _k: number, run?: Run): Promise<Hit[][]> {
    return this.piece("truth", () => [[{ id: 7, score: 0.9 }]], run);
  }

  build(request: BuildRequest, run?: Run): Promise<LabIndex> {
    this.builds.push(request);
    const { kind, params = {} } = request;
    const { count, dim } = this.madeUp!;
    const { bytes, buildMs } = this.outcomes[kind as BasicKind];
    return this.piece(`build ${kind}`, () => ({ id: kind, kind, seed: 1, params, settings: {}, count, dim, bytes, keepsVectors: true, buildMs }), run);
  }

  benchmark(id: string, request: BenchmarkRequest, run?: Run): Promise<Benchmark> {
    this.benchmarks.push(request);
    return this.piece(`measure ${id}`, () => {
      const { recall, ms, compared } = this.outcomes[id as BasicKind];
      return {
        k: request.k, settings: {}, recall, recallPerQuestion: [], time: { mean: ms, median: ms, p95: ms * 1.5, slowest: ms * 2 }, questionsPerSecond: 1000 / ms, compared, comparedShare: Math.min(compared / this.madeUp!.count, 1),
        timing: { clockStepMs: 0.1, blockMs: 1, rounds: 5, warmUpSearches: 300, timedSearches: 4000, note: "Timed on this device." },
      };
    }, run);
  }

  drop(id: string): void {
    this.did.push(`drop ${id}`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.did.push("close");
    for (const { fail } of this.open.splice(0)) fail(Object.assign(new Error("Stopped."), { name: "AbortError" }));
  }

  load = () => Promise.reject(new Error("The stress test has no passages to load."));
  project = this.load;
  search = this.load;
  anatomy = this.load;

  /** How far the work at hand is, from 0 to 1. The first time says that its turn has come. */
  progress = (done: number) => settle(() => this.open[0].run?.onProgress?.(done));

  /** Ends so many pieces of work well. */
  async finish(pieces = 1): Promise<void> {
    for (let i = 0; i < pieces; i++) await settle(() => this.open.shift()!.go());
  }

  fail = (message: string) => settle(() => this.open.shift()!.fail(new Error(message)));

  /** Ends all there is to do. */
  async finishAll(): Promise<void> {
    while (this.open.length) await this.finish();
  }

  private piece<T>(what: string, answer: () => T, run?: Run): Promise<T> {
    this.did.push(what);
    return new Promise((resolve, reject) => this.open.push({ run, go: () => resolve(answer()), fail: reject }));
  }
}
