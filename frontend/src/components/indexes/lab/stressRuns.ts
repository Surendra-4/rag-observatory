/** Runs the stress test, one index after the other, and keeps what came out for as long as the tab is open. */

import * as React from "react";
import type { StepStatus } from "@/components/ui/Thread";
import { onAccountChange } from "@/lib/auth/token";
import { createLab, type Benchmark, type Lab, type LabIndex, type Run } from "@/lib/lab/client";
import type { Hit, IndexKind, Vectors } from "@/lib/lab/types";
import { groupsIn, NEAREST, QUESTIONS, SEED, type Choice, type Size } from "./stress";

/** What is going on in the step that runs. "waiting": something else in this tab is being built or measured first. */
type Doing = "starting" | "waiting" | "building" | "measuring";

/** One index of a test. */
export type StressStep = {
  kind: IndexKind;
  /** All its settings, those for building and those for searching. */
  settings: Readonly<Record<string, number>>;
  /** "skipped" when the test ended before this was done. */
  status: StepStatus;
  /** Null before it starts. */
  doing: Doing | null;
  /** How far that is, in whole percent. */
  progress: number;
  /** Milliseconds it will still take, going by how it went so far. Null while that says too little. */
  left: number | null;
  /** What was built. The index itself goes as soon as it is measured. */
  index: LabIndex | null;
  benchmark: Benchmark | null;
  /** Why it could not be built or measured. */
  error: string | null;
};

/** How a test ended. "left": its page was left. "hidden": the tab was out of sight for too long. "failed": there were no vectors. */
export type Ending = "finished" | "stopped" | "left" | "hidden" | "failed";

export type StressRun = {
  size: Size;
  /** Whether its vectors have been waiting for a while: something else in this tab is being built or measured first. */
  waits?: boolean;
  /** Milliseconds it took to make the vectors and the questions and to find the true nearest. Null while they are not there. */
  madeMs: number | null;
  /** The exact scan first, then the others in the order they are built. */
  steps: readonly StressStep[];
  /** Null while it runs. */
  ending: Ending | null;
  /** Why it failed. */
  error: string | null;
};

/** What waits longer than this for its turn says so. */
const PATIENCE_MS = 1200;
/** How fast a build went in less time than this says little about the rest. */
const TELLING_MS = 2000;

const FRESH = { status: "waiting", doing: null, progress: 0, left: null, index: null, benchmark: null, error: null } as const;

class StressRuns {
  /** Whether the latest test worked on the page's own thread, for want of a worker. Known once its vectors are made. */
  onPageThread = false;
  /** Newest first. Only the first can be running. */
  private runs: readonly StressRun[] = [];
  private readonly listeners = new Set<() => void>();
  private lab: Lab | null = null;
  private wayOut: Ending = "stopped";

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.runs;

  isRunning = () => this.runs[0]?.ending === null;

  /**
   * The lab holds all the vectors, so it is there only while it is needed: it is made here and closed at the end. Every
   * index holds them once more, so each goes as soon as it is measured.
   */
  start = async (size: Size, choices: readonly Choice[]): Promise<Ending | null> => {
    if (this.lab) return null;
    const lab = (this.lab = createLab());
    const steps = [{ kind: "flat", settings: {} } as const, ...choices].map((choice): StressStep => ({ ...choice, ...FRESH }));
    this.runs = [{ size, steps, waits: false, madeMs: null, ending: null, error: null }, ...this.runs];
    this.tell();
    try {
      const [questions, makingMs] = await this.prepare((run) => lab.loadMadeUp({ ...size, clusters: groupsIn(size), seed: SEED, questions: QUESTIONS }, run));
      this.onPageThread = lab.onPageThread;
      const [truth, truthMs] = await this.prepare((run) => lab.trueHits(questions, NEAREST, run));
      this.set({ madeMs: makingMs + truthMs });
      for (const at of steps.keys()) await this.measure(lab, at, questions, truth);
      return this.end("finished");
    } catch (error) {
      return isStop(error) ? this.end(this.wayOut) : this.end("failed", (error as Error).message);
    } finally {
      lab.close();
      this.lab = null;
    }
  };

  /** Ends the test that runs, if one does. What is measured already stays. */
  stop = (why: Ending = "stopped"): void => {
    if (!this.lab) return;
    this.wayOut = why;
    this.lab.close(); // whatever it was doing fails with an AbortError
  };

  /** Ends the test that runs, and leaves nothing of any. */
  forget(): void {
    this.stop();
    this.onPageThread = false;
    this.runs = [];
    this.tell();
  }

  /** Something the whole test needs, and the milliseconds it took from the moment its turn had come. */
  private async prepare<T>(work: (run: Run) => Promise<T>): Promise<[T, number]> {
    let start = performance.now();
    const made = await this.inTurn(work, () => this.set({ waits: true }), () => {
      start = performance.now();
      this.set({ waits: false });
    });
    return [made, performance.now() - start];
  }

  /** Builds one index and measures it. One that fails, for want of memory perhaps, does not take the others with it. */
  private async measure(lab: Lab, at: number, questions: Vectors, truth: Hit[][]): Promise<void> {
    const { kind, settings } = this.runs[0].steps[at];
    let index: LabIndex | null = null;
    try {
      this.setStep(at, { status: "running" });
      index = await this.follow(at, "building", (run) => lab.build({ kind, params: settings }, run));
      this.setStep(at, { index });
      const { id } = index;
      const benchmark = await this.follow(at, "measuring", (run) => lab.benchmark(id, { questions, truth, k: NEAREST }, run));
      this.setStep(at, { benchmark, status: "done" });
    } catch (error) {
      if (isStop(error)) throw error;
      this.setStep(at, { status: "failed", error: (error as Error).message });
    } finally {
      if (index) lab.drop(index.id);
    }
  }

  /** Shows how far a piece of work of one step is. */
  private follow<T>(at: number, doing: Doing, work: (run: Run) => Promise<T>): Promise<T> {
    this.setStep(at, { doing: "starting", progress: 0, left: null });
    let start: number | null = null;
    return this.inTurn(work, () => this.setStep(at, { doing: "waiting" }), (done) => {
      start ??= performance.now();
      const progress = Math.floor(done * 100);
      const shown = this.runs[0].steps[at];
      if (shown.doing === doing && shown.progress === progress) return;
      const spent = performance.now() - start;
      this.setStep(at, { doing, progress, left: spent > TELLING_MS && done > 0 ? (spent / done) * (1 - done) : null });
    });
  }

  /** Has the lab do something. `onWait`: its turn is long in coming. `onProgress`: the first time, that it has come. */
  private async inTurn<T>(work: (run: Run) => Promise<T>, onWait: () => void, onProgress: (done: number) => void): Promise<T> {
    const impatient = setTimeout(onWait, PATIENCE_MS);
    try {
      return await work({ onProgress: (done) => { clearTimeout(impatient); onProgress(done); } });
    } finally {
      clearTimeout(impatient);
    }
  }

  private end(ending: Ending, error: string | null = null): Ending {
    if (!this.runs.length) return ending; // forgotten meanwhile
    const steps = this.runs[0].steps.map((step): StressStep => (step.status === "waiting" || step.status === "running" ? { ...step, status: "skipped" } : step));
    this.set({ steps, ending, error });
    return ending;
  }

  private setStep(at: number, patch: Partial<StressStep>): void {
    this.set({ steps: this.runs[0].steps.map((step, i) => (i === at ? { ...step, ...patch } : step)) });
  }

  private set(patch: Partial<StressRun>): void {
    this.runs = [{ ...this.runs[0], ...patch }, ...this.runs.slice(1)];
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}

const isStop = (error: unknown): boolean => (error as Error)?.name === "AbortError";

const stressRuns = new StressRuns();
// What one person tried is nothing to show the next, though none of it comes from their files.
onAccountChange(() => stressRuns.forget());

/** Whether a test goes on. An index someone builds or measures meanwhile waits until the test is done with its present one. */
export const useStressIsOn = (): boolean => React.useSyncExternalStore(stressRuns.subscribe, stressRuns.isRunning, () => false);

/** The tests of this tab, newest first, and how to start and stop one. */
export function useStressRuns() {
  const runs = React.useSyncExternalStore(stressRuns.subscribe, stressRuns.getSnapshot, stressRuns.getSnapshot);
  return { runs, onPageThread: stressRuns.onPageThread, start: stressRuns.start, stop: stressRuns.stop };
}
