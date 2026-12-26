/**
 * What the Evaluate room holds while the tab is open: the test sets of the account and the one that is open, what to measure, the
 * runs, and the run that is going on. It is kept in memory, so that a look at another room loses nothing and a run goes on.
 * Nothing is kept in the browser: a test question is with the server once it is saved, and a run keeps its place there.
 *
 * Nothing is measured until the person says so. A run that was left in the middle waits until they press "Go on".
 */

import { ApiError, budgetApi, evaluateApi, pipelinesApi } from "@/lib/api";
import type { Budget } from "@/lib/api/budget";
import type { NewRun, QuestionResult, RunCosts, RunEntry, TestQuestion, TestSet, TestSetEntry, WholeRun } from "@/lib/api/evaluate";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { onAccountChange } from "@/lib/auth/token";
import { count } from "@/lib/usage";
import { asError } from "@/lib/utils/asError";
import { plural } from "@/lib/utils/format";
import { pause } from "@/lib/utils/pause";
import { longFor } from "./values";
import { AT_FIRST, metricOf, withCompany } from "./words";

/** Something that is asked of the server, with the last answer that came. */
export interface Fetched<T> {
  answer: T | null;
  loading: boolean;
  error: Error | null;
}

/** How a run goes on. */
export interface Going {
  /** Which run. */
  id: string;
  state: "going" | "waiting" | "failed";
  /** With "waiting": when it goes on, in milliseconds since 1970. */
  until?: number;
  /** Why it waits, in the server's words. */
  why?: string | null;
  error?: Error;
}

/** A run that asks the chat model and was not made yet: what it takes, in the server's numbers. */
export interface Prepared { body: NewRun; costs: RunCosts }

/** What came of an import. */
export interface Imported { added: number; problems: Array<{ line: number; message: string }> }

export type Way = "by_hand" | "asked_before" | "imported" | "suggested";

/** A change to the questions of a test set, so that it can be made again on a newer copy. */
type Edit = (questions: readonly TestQuestion[]) => TestQuestion[];

export interface RoomState {
  sets: Fetched<{ test_sets: TestSetEntry[]; most: number; most_questions: number }>;
  /** The test set that is open, whole. `id`: the one that was asked for. */
  open: Fetched<TestSet> & { id: string | null };
  runs: Fetched<{ runs: RunEntry[]; offered: string[] }>;
  /** The run whose results are shown. */
  run: Fetched<WholeRun> & { id: string | null };
  /** Null until they came. */
  pipelines: SavedPipeline[] | null;
  budget: Budget | null;

  ticked: ReadonlySet<string>;
  /** How many passages from the top count. */
  k: number;
  /** Null: as the site does it. */
  pipeline: string | null;
  /** How many answers are judged. */
  judged: number;

  /** What it takes is being asked for, or the run is being made. */
  preparing: boolean;
  prepared: Prepared | null;
  /** Why no run was made. */
  notMade: Error | null;
  going: Going | null;

  saving: boolean;
  /** Why a test set was not saved or deleted. */
  problem: Error | null;
  /** Why a run was not deleted. */
  notDeleted: Error | null;
  /** The test set was changed in another tab or on another device since it was opened here. What was being saved is not lost. */
  elsewhere: boolean;
  /** The last thing that was done, for a screen reader. What a message on the page says is not said here again. */
  said: string;
}

const NOTHING = { answer: null, loading: false, error: null };
const START: RoomState = {
  sets: NOTHING, open: { ...NOTHING, id: null }, runs: NOTHING, run: { ...NOTHING, id: null }, pipelines: null, budget: null,
  ticked: new Set(AT_FIRST), k: 5, pipeline: null, judged: 5,
  preparing: false, prepared: null, notMade: null, going: null, saving: false, problem: null, notDeleted: null, elsewhere: false, said: "",
};

/** The most answers that one run has judged: `Run.judged` in src/evaluation/contracts.py. */
export const MOST_JUDGED = 10;
/** The most passages from the top that can count: `Run.k` there. */
export const MOST_K = 20;
/** What a first test set is called. It can be renamed. */
const FIRST_NAME = "My test questions";
/** The least time between two slices where one brought nothing new. */
const NOTHING_NEW_MS = 2000;

export class Room {
  private state = START;
  private listeners = new Set<() => void>();
  private stopping: AbortController | null = null;
  /** The change that another copy of the test set stood in the way of. */
  private held: { edit: Edit; said: string; way?: Way } | null = null;
  /** Goes up with every choice, so that the price of what was chosen before is not taken for that of now. */
  private choices = 0;
  /** Goes up when another account comes, so that no answer reaches the wrong one. */
  private era = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.state;

  private set(patch: Partial<RoomState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Empties the room: somebody else is signed in, or nobody. */
  forget = () => {
    this.era++;
    this.stopping?.abort();
    this.stopping = this.held = null;
    this.set(START);
  };

  /** Runs `work`, and hands on what comes of it unless the account has changed meanwhile. */
  private async here<T>(work: Promise<T>, came: (value: T) => void | Promise<void>, failed: (error: Error) => void | Promise<void> = () => {}): Promise<void> {
    const era = this.era;
    let value: T;
    try {
      value = await work;
    } catch (e) {
      if (era === this.era) await failed(asError(e));
      return;
    }
    if (era === this.era) await came(value);
  }

  // ---- What there is ------------------------------------------------------- //

  /** Everything the room begins with. The newest test set and the newest run are opened. */
  load = async (): Promise<void> => {
    await Promise.all([this.loadSets(), this.loadRuns(), this.loadBudget(), this.here(pipelinesApi.getPipelines(), ({ pipelines }) => {
      // The one that is in use in Ask is the first choice, until another is made.
      const chosen = this.state.pipelines ? pipelines.find(({ id }) => id === this.state.pipeline) : pipelines.find(({ in_use }) => in_use);
      this.set({ pipelines, pipeline: chosen?.id ?? null });
    })]);
  };

  loadSets = (): Promise<void> => {
    if (this.state.sets.loading) return Promise.resolve();
    this.set({ sets: { ...this.state.sets, loading: true, error: null } });
    return this.here(evaluateApi.getTestSets(), async (answer) => {
      this.set({ sets: { answer, loading: false, error: null } });
      const { id } = this.state.open;
      const still = answer.test_sets.find((one) => one.id === id);
      const newest = [...answer.test_sets].sort((a, b) => b.updated_at - a.updated_at)[0];
      if (still) { if (still.rev !== this.state.open.answer?.entry.rev) await this.openSet(still.id); } else if (newest) await this.openSet(newest.id);
      else this.set({ open: START.open });
    }, (error) => this.set({ sets: { ...this.state.sets, loading: false, error } }));
  };

  loadRuns = (): Promise<void> => {
    if (this.state.runs.loading) return Promise.resolve();
    this.set({ runs: { ...this.state.runs, loading: true, error: null } });
    return this.here(evaluateApi.getRuns(), async (came) => {
      // A slice that came meanwhile knows more of its run than this list.
      const have = new Map(this.state.runs.answer?.runs.map((one) => [one.id, one]));
      const answer = { ...came, runs: came.runs.map((one) => { const mine = have.get(one.id); return mine && mine.done > one.done ? mine : one; }) };
      this.set({ runs: { answer, loading: false, error: null } });
      const { id } = this.state.run;
      // One that was made and never begun has nothing to show yet.
      const newest = this.newestFirst().find(({ done }) => done > 0) ?? this.newestFirst()[0];
      if (!answer.runs.some((one) => one.id === id)) { if (newest) await this.openRun(newest.id); else this.set({ run: START.run }); }
    }, (error) => this.set({ runs: { ...this.state.runs, loading: false, error } }));
  };

  /** Where it does not come, the room says nothing about it: the server still keeps to it. */
  private loadBudget = (): Promise<void> => this.here(budgetApi.getBudget(), (budget) => this.set({ budget }));

  newestFirst = (): RunEntry[] => [...(this.state.runs.answer?.runs ?? [])].sort((a, b) => b.made_at - a.made_at);

  openSet = (id: string): Promise<void> => {
    this.set({ open: { id, answer: this.state.open.id === id ? this.state.open.answer : null, loading: true, error: null }, elsewhere: false, problem: null });
    return this.here(evaluateApi.getTestSet(id), (answer) => { if (this.state.open.id === id) this.set({ open: { id, answer, loading: false, error: null } }); },
      (error) => { if (this.state.open.id === id) this.set({ open: { ...this.state.open, loading: false, error } }); });
  };

  openRun = (id: string): Promise<void> => {
    this.set({ run: { id, answer: this.state.run.id === id ? this.state.run.answer : null, loading: true, error: null } });
    return this.here(evaluateApi.getRun(id), (answer) => { if (this.state.run.id === id) this.set({ run: { id, answer, loading: false, error: null } }); },
      (error) => { if (this.state.run.id === id) this.set({ run: { ...this.state.run, loading: false, error } }); });
  };

  // ---- Test questions -------------------------------------------------------- //

  private keepSet(set: TestSet, said: string) {
    const { answer } = this.state.sets;
    const others = answer?.test_sets.filter(({ id }) => id !== set.entry.id) ?? [];
    this.set({
      sets: { ...this.state.sets, answer: answer && { ...answer, test_sets: [set.entry, ...others] } },
      open: { id: set.entry.id, answer: set, loading: false, error: null }, saving: false, problem: null, elsewhere: false, said,
    });
  }

  /** Changes the open test set, or makes the first one. Resolves to whether it was saved. */
  private async change(edit: Edit, said: string, { name, way }: { name?: string; way?: Way } = {}): Promise<boolean> {
    if (this.state.saving) return false;
    const { answer: open } = this.state.open;
    const questions = edit(open?.questions ?? []);
    this.set({ saving: true, problem: null, elsewhere: false });
    this.held = { edit, said, way };
    let saved = false;
    await this.here(
      open ? evaluateApi.changeTestSet(open.entry.id, { rev: open.entry.rev, name: name ?? open.entry.name, questions }) : evaluateApi.saveTestSet({ name: name ?? FIRST_NAME, questions }),
      (set) => {
        saved = true;
        this.held = null;
        if (way) count("test_set_made", { kind: way });
        this.keepSet(set, said);
      },
      (error) => {
        const elsewhere = error instanceof ApiError && error.code === "changed_elsewhere";
        this.set({ saving: false, problem: elsewhere ? null : error, elsewhere });
      },
    );
    return saved;
  }

  /** Keeps a question: a new one, or a changed one in its place. */
  keepQuestion = (question: TestQuestion, way?: Way): Promise<boolean> => this.change((all) => {
    const at = all.findIndex(({ id }) => id === question.id);
    return at < 0 ? [...all, question] : all.map((one, i) => (i === at ? question : one));
  }, "", { way });

  addQuestions = (questions: readonly TestQuestion[], way: Way): Promise<boolean> =>
    this.change((all) => [...all, ...questions], "", { way });

  deleteQuestion = (id: string): Promise<boolean> => this.change((all) => all.filter((one) => one.id !== id), "The question is deleted.");

  rename = (name: string): Promise<boolean> => this.change((all) => [...all], `The test set is called “${name}” now.`, { name });

  /** Fetches the copy that was changed elsewhere, and makes the change on it that could not be saved here. */
  bringTogether = async (): Promise<boolean> => {
    const { id } = this.state.open;
    const held = this.held;
    if (!id || !held) return false;
    await this.openSet(id);
    return this.state.open.answer && !this.state.open.error ? this.change(held.edit, held.said, { way: held.way }) : false;
  };

  /** Another test set, empty. */
  newSet = (name: string): Promise<boolean> => this.make({ name, questions: [] });

  private async make(body: { name: string; questions: TestQuestion[] }): Promise<boolean> {
    if (this.state.saving) return false;
    this.set({ saving: true, problem: null, elsewhere: false });
    let made = false;
    await this.here(evaluateApi.saveTestSet(body), (set) => { made = true; this.keepSet(set, `The test set “${set.entry.name}” is made.`); }, (problem) => this.set({ saving: false, problem }));
    return made;
  }

  /** How many runs go when a test set goes: the server deletes them with it. */
  runsOf = (set: string): number => this.state.runs.answer?.runs.filter(({ test_set }) => test_set === set).length ?? 0;

  deleteSet = async (id: string): Promise<void> => {
    if (this.state.saving) return;
    const its = (run: string | undefined) => this.state.runs.answer?.runs.some((one) => one.id === run && one.test_set === id);
    if (its(this.state.going?.id)) this.stop();
    this.set({ saving: true, problem: null });
    await this.here(evaluateApi.deleteTestSet(id), async () => {
      const { answer } = this.state.sets;
      const { answer: known } = this.state.runs;
      const shown = its(this.state.run.id ?? undefined);
      this.set({ runs: { ...this.state.runs, answer: known && { ...known, runs: known.runs.filter(({ test_set }) => test_set !== id) } }, ...(shown && { run: START.run }) });
      const [newest] = this.newestFirst();
      if (shown && newest) void this.openRun(newest.id);
      const left = answer?.test_sets.filter((one) => one.id !== id) ?? [];
      this.set({ saving: false, said: "The test set is deleted.", sets: { ...this.state.sets, answer: answer && { ...answer, test_sets: left } }, open: START.open });
      if (left[0]) await this.openSet(left[0].id);
    }, (problem) => this.set({ saving: false, problem }));
  };

  /** Sends a table to the server, which reads it line by line. Resolves to what came of it, or null if nothing did. */
  importTable = async (form: "csv" | "jsonl", text: string): Promise<Imported | null> => {
    if (!this.state.open.answer && !(await this.newSet(FIRST_NAME))) return null;
    const { id } = this.state.open;
    if (!id) return null;
    this.set({ saving: true, problem: null });
    let came: Imported | null = null;
    await this.here(evaluateApi.importQuestions(id, { form, text }), async ({ added, problems }) => {
      came = { added, problems };
      if (added) count("test_set_made", { kind: "imported" });
      await this.openSet(id);
      const entry = this.state.open.answer?.entry;
      const { answer } = this.state.sets;
      this.set({
        saving: false, said: `${plural(added, "question")} added. ${problems.length ? `${plural(problems.length, "line")} did not fit.` : ""}`.trim(),
        sets: { ...this.state.sets, answer: answer && entry ? { ...answer, test_sets: answer.test_sets.map((one) => (one.id === id ? entry : one)) } : answer },
      });
    }, (problem) => this.set({ saving: false, problem }));
    return came;
  };

  /** Takes away what was said about a save that did not work: the form it was about is closed. */
  settle = () => { this.held = null; this.set({ problem: null, elsewhere: false }); };

  // ---- What to measure ------------------------------------------------------- //

  /** Another choice makes what the last one would take worth nothing. */
  private choose(patch: Partial<RoomState>) {
    this.choices++;
    this.set({ ...patch, prepared: null, notMade: null });
  }

  tick = (id: string, on: boolean) => {
    const ticked = new Set(this.state.ticked);
    if (on) ticked.add(id);
    else ticked.delete(id);
    this.choose({ ticked });
  };
  setK = (k: number) => this.choose({ k });
  setPipeline = (pipeline: string | null) => this.choose({ pipeline });
  setJudged = (judged: number) => this.choose({ judged });

  /** The metrics that are ticked and that this server has, with those that always come along. */
  chosen = (): string[] => {
    const { offered } = this.state.runs.answer ?? {};
    return withCompany(this.state.ticked).filter((id) => !offered || offered.includes(id));
  };

  judges = (): boolean => this.chosen().some((id) => metricOf(id)?.kind === "judged");

  // ---- Measuring -------------------------------------------------------------- //

  /** Asks the server what a run would take. One that asks the chat model nothing begins at once: there is nothing to think over. */
  prepare = async (): Promise<void> => {
    const { open, k, pipeline, judged, preparing } = this.state;
    const metrics = this.chosen();
    if (!open.answer || preparing || !metrics.length) return;
    this.set({ preparing: true, notMade: null, prepared: null });
    const body: NewRun = { test_set: open.answer.entry.id, pipeline, metrics, k, judged: this.judges() ? Math.min(judged, MOST_JUDGED, open.answer.questions.length) : 0 };
    const choice = this.choices;
    await this.here(evaluateApi.checkRun(body), async (costs) => {
      if (choice !== this.choices) return this.set({ preparing: false });
      if (costs.calls === 0) return this.begin(body);
      this.set({ preparing: false, prepared: { body, costs }, said: `This takes up to ${plural(costs.calls, "call")} to the chat model and about ${longFor(costs.seconds)}. It has not begun.` });
    }, (notMade) => this.set({ preparing: false, notMade }));
  };

  /** Has the server make the run, and begins it. */
  begin = async (body: NewRun): Promise<void> => {
    this.set({ preparing: true, notMade: null });
    await this.here(evaluateApi.startRun(body), async ({ id }) => {
      this.set({ preparing: false, prepared: null, going: { id, state: "going" }, said: "Measuring has begun." });
      await this.openRun(id);
      void this.loadRuns();
      await this.go(id);
    }, (notMade) => this.set({ preparing: false, notMade }));
  };

  /** Does not begin it. Nothing was made, so there is nothing to take back. */
  drop = () => { this.choose({}); this.set({ said: "Nothing was measured." }); };

  /** Slice after slice, until the run is done, is stopped here, or something fails. */
  go = async (id: string): Promise<void> => {
    if (this.stopping) return;
    const era = this.era;
    const stopping = (this.stopping = new AbortController());
    const mine = () => era === this.era && this.stopping === stopping;
    this.set({ going: { id, state: "going" } });
    try {
      for (;;) {
        const { entry, results, wait_s, why } = await this.slice(id, stopping.signal);
        if (!mine()) return;
        if (entry) this.take(entry, results);
        if (entry?.state === "done") {
          this.set({ said: `Measured: ${plural(entry.done, "question")}.` });
          break;
        }
        if (wait_s > 0) {
          this.set({ going: { id, state: "waiting", until: Date.now() + wait_s * 1000, why }, said: `The run waits. ${why ? `${why} ` : ""}It goes on in ${longFor(wait_s)}.` });
          await pause(wait_s * 1000, stopping.signal);
          this.set({ going: { id, state: "going" }, said: "The run goes on." });
        } else {
          if (entry) this.set({ said: `${entry.done} of ${plural(entry.of, "question")} measured.` });
          if (!results.length) await pause(NOTHING_NEW_MS, stopping.signal);
        }
      }
      this.stopping = null;
      this.set({ going: null });
    } catch (e) {
      if (!mine()) return;
      this.stopping = null;
      this.set({ going: { id, state: "failed", error: asError(e) } });
    }
    // With the words of the passages, which a slice does not bring, and the budget as it is now.
    await Promise.all([this.state.run.id === id ? this.openRun(id) : null, this.loadBudget()]);
  };

  /** One slice. An account that measured too often in the last minutes waits as well, and is told by the server for how long. */
  private async slice(id: string, signal: AbortSignal): Promise<{ entry: RunEntry | null; results: QuestionResult[]; wait_s: number; why: string | null }> {
    try {
      return await evaluateApi.goOn(id, signal);
    } catch (e) {
      const wait = e instanceof ApiError && e.status === 429 ? Number(e.details?.retry_after_s) : 0;
      if (!(wait > 0)) throw e;
      return { entry: null, results: [], wait_s: wait, why: (e as ApiError).message };
    }
  }

  /** What a slice brought, into the list and into the results that are shown. */
  private take(entry: RunEntry, results: readonly QuestionResult[]) {
    const { runs, run } = this.state;
    const list = runs.answer?.runs ?? [];
    const all = list.some(({ id }) => id === entry.id) ? list.map((one) => (one.id === entry.id ? entry : one)) : [entry, ...list];
    const fresh = new Set(results.map(({ question_id }) => question_id));
    this.set({
      runs: { ...runs, answer: { offered: [], ...runs.answer, runs: all } },
      // Whether all the words of these fit into one answer is not known before they are asked for.
      ...(run.answer?.entry.id === entry.id && { run: { ...run, answer: { ...run.answer, entry, texts_left_out: 0, results: [...run.answer.results.filter(({ question_id }) => !fresh.has(question_id)), ...results] } } }),
    });
  }

  /** Stops here. The run keeps its place on the server. */
  stop = () => {
    const { going } = this.state;
    this.stopping?.abort();
    this.stopping = null;
    this.set({ going: null, said: "The run is stopped. It keeps its place." });
    if (going && this.state.run.id === going.id) void this.openRun(going.id);
  };

  deleteRun = async (id: string): Promise<void> => {
    if (this.state.saving) return;
    if (this.state.going?.id === id) this.stop();
    this.set({ saving: true, notDeleted: null });
    await this.here(evaluateApi.deleteRun(id), async () => {
      const { answer } = this.state.runs;
      this.set({ saving: false, said: "The run is deleted.", runs: { ...this.state.runs, answer: answer && { ...answer, runs: answer.runs.filter((one) => one.id !== id) } } });
      if (this.state.run.id !== id) return;
      const [newest] = this.newestFirst();
      if (newest) await this.openRun(newest.id);
      else this.set({ run: START.run });
    }, (notDeleted) => this.set({ saving: false, notDeleted }));
  };
}

export const room = new Room();
onAccountChange(room.forget);
