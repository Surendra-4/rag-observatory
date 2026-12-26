/**
 * What the Build room holds while the tab is open: the pipelines of the account, the one that is being worked on, and what was
 * tried with it. It is kept in memory, so that a look at another room loses nothing that is not saved, and making
 * passages goes on. Nothing is kept in the browser.
 *
 * A pipeline that is being worked on goes to the server when the person saves it, tries it or asks what it would take. Nothing
 * else sends it.
 */

import { ApiError, pipelinesApi, searchApi, type RetrievalResult } from "@/lib/api";
import type { CheckedPipeline, CopiesResponse, Pipeline, PipelinesResponse, SavedPipeline, TriedCut } from "@/lib/api/pipelines";
import { onAccountChange } from "@/lib/auth/token";
import { asError } from "@/lib/utils/asError";
import { plural } from "@/lib/utils/format";
import { pause } from "@/lib/utils/pause";
import { insideRange, mostOverlap, overPassagesOf, same, samePassages, stagesThatDiffer, withValue } from "./pipeline";
import { PRESETS, pipelineOf } from "./presets";
import { STAGE_WORDS } from "./words";

/** The pipeline that is being worked on. */
export interface Opened {
  /** Null: it was never saved. */
  id: string | null;
  /** Of the copy that `before` is. */
  rev: number;
  name: string;
  draft: Pipeline;
  /** As it was saved, or as it was started from. */
  before: Pipeline;
  /** The name that goes with it. Null for one that was never saved. */
  savedName: string | null;
  /** The preset it was started from. */
  preset: string | null;
}

/** How making the passages of a pipeline goes. */
export interface Making {
  /** Which pipeline. */
  id: string;
  state: "going" | "waiting" | "stopped" | "no_room" | "failed";
  made: number;
  of: number | null;
  /** With "waiting": when it goes on, in milliseconds since 1970. */
  until?: number;
  /** Why it does not go on, in the server's words. */
  why?: string | null;
}

/** Something that was asked of the server for one state of the pipeline. */
export interface Asked<T, Q = object> {
  /** What it was asked with, to tell whether it still holds. */
  with: Q;
  going: boolean;
  answer: T | null;
  error: Error | null;
}

/** Two pipelines to try a question with. */
export interface Pair {
  now: Pipeline;
  then: Pipeline;
  /** What `now` is: the pipeline as it was saved, or as the site does it. */
  against: "saved" | "site";
}

/** Both lists that one question gave. */
export interface TwoLists {
  now: RetrievalResult[];
  /** Null where there is no change to try: `now` is then what the pipeline finds. */
  then: RetrievalResult[] | null;
  /** Calls to the chat model that the two searches took. */
  calls: number;
}

export type QuestionTrial = Asked<TwoLists, { question: string } & Pair>;
export type CutTrial = Asked<TriedCut, { doc: string; cleaning: Pipeline["cleaning"]; cutting: Pipeline["cutting"]; model: string }>;

export interface RoomState {
  answer: PipelinesResponse | null;
  loading: boolean;
  error: Error | null;
  opened: Opened | null;
  saving: boolean;
  /** Why it was not saved, or not put in use, or not deleted. */
  problem: Error | null;
  /** Another tab or device changed the pipeline since it was opened here. The other version, or null if that did not come. */
  elsewhere: { other: SavedPipeline | null } | null;
  making: Making | null;
  /** What it would take. */
  checked: Asked<CheckedPipeline, Pipeline> | null;
  /** The question to try, as it is typed. */
  question: string;
  asked: QuestionTrial | null;
  /** The file to cut on trial, by its id. */
  doc: string | null;
  cut: CutTrial | null;
  copies: Asked<CopiesResponse, number> | null;
  /** The last thing that was done, for a screen reader. */
  said: string;
}

const AT_FIRST: RoomState = {
  answer: null, loading: false, error: null, opened: null, saving: false, problem: null, elsewhere: null, making: null, checked: null,
  question: "", asked: null, doc: null, cut: null, copies: null, said: "",
};

/** The least time between two slices where one brought nothing new. */
const NOTHING_NEW_MS = 2000;

export class Room {
  private state = AT_FIRST;
  private listeners = new Set<() => void>();
  /** The overlap as it was asked for: a small passage size holds it back only while it lasts. */
  private overlap: number | null = null;
  private stop: AbortController | null = null;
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
    this.stop?.abort();
    this.stop = this.overlap = null;
    this.set(AT_FIRST);
  };

  /** Runs `work`, and hands on what comes of it unless the account has changed meanwhile. */
  private async here<T>(work: Promise<T>, came: (value: T) => void, failed: (error: Error) => void): Promise<void> {
    const era = this.era;
    try {
      const value = await work;
      if (era === this.era) came(value);
    } catch (e) {
      if (era === this.era) failed(asError(e));
    }
  }

  // ---- The pipelines there are -------------------------------------------- //

  /** Asks for them. What is being worked on stays as it is, unless it was not touched yet. */
  load = (): Promise<void> => {
    if (this.state.loading) return Promise.resolve();
    this.set({ loading: true, error: null });
    return this.here(pipelinesApi.getPipelines(), (answer) => {
      this.set({ answer, loading: false });
      const { opened } = this.state;
      if (opened && this.unsaved()) return;
      const latest = [...answer.pipelines].sort((a, b) => b.updated_at - a.updated_at)[0];
      const entry = opened ? answer.pipelines.find((one) => one.id === opened.id) : answer.pipelines.find((one) => one.in_use) ?? latest;
      if (entry) this.show(entry);
      else this.start("site");
    }, (error) => this.set({ error, loading: false }));
  };

  private show(entry: SavedPipeline) {
    this.overlap = entry.pipeline.cutting.overlap;
    this.set({
      opened: { id: entry.id, rev: entry.rev, name: entry.name, savedName: entry.name, draft: entry.pipeline, before: entry.pipeline, preset: null },
      problem: null, elsewhere: null,
    });
  }

  open = (id: string) => {
    const entry = this.state.answer?.pipelines.find((one) => one.id === id);
    if (entry) this.show(entry);
  };

  /** A new pipeline, as a preset has it. */
  start = (preset: string) => {
    const { answer } = this.state;
    const from = PRESETS.find((one) => one.id === preset);
    if (!answer || !from) return;
    const draft = pipelineOf(from, answer.server, { offered: new Set(answer.offered) });
    this.overlap = draft.cutting.overlap;
    this.set({ opened: { id: null, rev: 0, name: this.newName(), savedName: null, draft, before: draft, preset }, problem: null, elsewhere: null });
  };

  private newName(): string {
    const taken = new Set(this.state.answer?.pipelines.map(({ name }) => name));
    for (let n = 1; ; n++) {
      const name = n === 1 ? "My pipeline" : `My pipeline ${n}`;
      if (!taken.has(name)) return name;
    }
  }

  /** The one that is open, as the server has it. */
  entry = (): SavedPipeline | null => this.state.answer?.pipelines.find(({ id }) => id === this.state.opened?.id) ?? null;

  // ---- Working on one ------------------------------------------------------- //

  private work(patch: Partial<Opened>) {
    const { opened } = this.state;
    if (opened) this.set({ opened: { ...opened, ...patch }, problem: null });
  }

  rename = (name: string) => this.work({ name });

  put = (draft: Pipeline) => this.work({ draft });

  change = (path: string, value: unknown) => {
    const { opened } = this.state;
    if (!opened) return;
    let draft = withValue(opened.draft, path, value);
    if (path === "cutting.overlap") this.overlap = value as number;
    if (path === "cutting.size") draft = withValue(draft, "cutting.overlap", Math.min(this.overlap ?? draft.cutting.overlap, mostOverlap(value as number)));
    this.put(draft);
  };

  undo = () => {
    const { opened } = this.state;
    if (!opened) return;
    this.overlap = opened.before.cutting.overlap;
    this.work({ draft: opened.before, name: opened.savedName ?? opened.name });
    this.set({ elsewhere: null, said: "Your changes were taken back." });
  };

  /** Whether opening another one would lose something that was done here. */
  touched = (): boolean => {
    const { opened } = this.state;
    return !!opened && (!same(opened.draft, opened.before) || (opened.savedName !== null && opened.name.trim() !== opened.savedName));
  };

  /** Whether there is something to save: a change, a new name, or a preset that was started from and never saved. */
  unsaved = (): boolean => {
    const { opened } = this.state;
    if (!opened) return false;
    if (opened.id === null) return opened.preset !== "site" || !same(opened.draft, opened.before);
    return !same(opened.draft, opened.before) || opened.name.trim() !== opened.savedName;
  };

  /** The names of the stages that were changed and not saved. */
  changed = (): string[] => {
    const { opened, answer } = this.state;
    if (!opened || !answer) return [];
    const before = opened.id === null ? insideRange(answer.server) : opened.before;
    return stagesThatDiffer(before, opened.draft).map(({ id }) => STAGE_WORDS[id].name);
  };

  // ---- Saving, using and deleting --------------------------------------------- //

  private keep(entry: SavedPipeline, said: string) {
    const { answer } = this.state;
    if (!answer) return;
    const others = answer.pipelines.filter(({ id }) => id !== entry.id).map((one) => (entry.in_use ? { ...one, in_use: false } : one));
    const at = answer.pipelines.findIndex(({ id }) => id === entry.id);
    const pipelines = [...others];
    pipelines.splice(at < 0 ? pipelines.length : at, 0, entry);
    this.set({ answer: { ...answer, pipelines }, said });
  }

  /** One that came out of a file, and is saved already. It is opened, unless that would lose what was done to the one that is open. */
  take = (entry: SavedPipeline) => {
    const stays = this.touched();
    this.keep(entry, `“${entry.name}” came out of the file and is saved.${stays ? " What you were working on is still open." : ""}`);
    if (!stays) this.show(entry);
  };

  save = (): Promise<void> => {
    const { opened, saving } = this.state;
    const name = opened?.name.trim();
    if (!opened || saving) return Promise.resolve();
    const lacks = (why: string) => { this.set({ problem: new Error(why) }); return Promise.resolve(); };
    if (!name) return lacks("Give the pipeline a name first.");
    if (!opened.draft.vectors.model.trim()) return lacks(`Write the name of the model first, in the stage “${STAGE_WORDS.vectors.name}”.`);
    this.set({ saving: true, problem: null, elsewhere: null });
    const { id, draft, rev } = opened;
    const sent = id === null ? pipelinesApi.savePipeline({ name, pipeline: draft })
      : pipelinesApi.changePipeline(id, { rev, ...(name !== opened.savedName && { name }), ...(!same(draft, opened.before) && { pipeline: draft }) });
    return this.here(sent, (entry) => {
      this.keep(entry, `“${entry.name}” is saved.`);
      const now = this.state.opened;
      // What was changed while it was on its way is still to be saved.
      const untouched = now && same(now.draft, draft);
      this.set({
        saving: false,
        opened: now && { ...now, id: entry.id, rev: entry.rev, before: entry.pipeline, savedName: entry.name, draft: untouched ? entry.pipeline : now.draft, name: now.name.trim() === name ? entry.name : now.name, preset: null },
      });
      if (entry.set.state === "to_make") void this.check(entry.pipeline);
    }, (error) => this.refused(error));
  };

  private async refused(error: Error) {
    const code = error instanceof ApiError ? error.code : null;
    const gone = error instanceof ApiError && error.status === 404 && code !== "http_404";
    if (code !== "changed_elsewhere" && !gone) {
      this.set({ saving: false, problem: error });
      return;
    }
    const id = this.state.opened?.id;
    await this.here(pipelinesApi.getPipelines(), (answer) => {
      const other = answer.pipelines.find((one) => one.id === id) ?? null;
      const { opened } = this.state;
      this.set({ answer, saving: false });
      if (other) this.set({ elsewhere: { other } });
      // It was deleted elsewhere. What is here is a new one now, and can still be saved.
      else if (opened) this.set({ opened: { ...opened, id: null, rev: 0, savedName: null }, problem: new Error("This pipeline was deleted elsewhere. Yours is still here, and saving it makes a new one.") });
    }, () => this.set({ saving: false, elsewhere: { other: null } }));
  }

  /** Saves what is here over the version that came from elsewhere. */
  keepMine = (): Promise<void> => {
    const { opened, elsewhere } = this.state;
    if (!opened || !elsewhere?.other) return Promise.resolve();
    this.set({ opened: { ...opened, rev: elsewhere.other.rev, before: elsewhere.other.pipeline, savedName: elsewhere.other.name }, elsewhere: null });
    return this.save();
  };

  /** Gives up what is here for the version that came from elsewhere. */
  takeTheirs = () => {
    const other = this.state.elsewhere?.other;
    if (!other) return;
    this.show(other);
    this.set({ said: "The other version is open now." });
  };

  /** Has Ask go through the pipeline from now on, or as the site does it again. */
  use = (id: string, on = true): Promise<void> => {
    const entry = this.state.answer?.pipelines.find((one) => one.id === id);
    if (!entry || this.state.saving) return Promise.resolve();
    this.set({ saving: true, problem: null });
    return this.here(pipelinesApi.changePipeline(id, { rev: entry.rev, in_use: on }), (now) => {
      this.keep(now, on ? `Ask goes through “${now.name}” from now on.` : "Ask works as the site does it again.");
      const { opened } = this.state;
      this.set({ saving: false, ...(opened?.id === id && { opened: { ...opened, rev: now.rev } }) });
    }, (error) => {
      this.set({ saving: false, problem: error });
      void this.load(); // what is on the page is not how it stands
    });
  };

  remove = (id: string): Promise<void> => {
    const entry = this.state.answer?.pipelines.find((one) => one.id === id);
    if (!entry || this.state.saving) return Promise.resolve();
    this.set({ saving: true, problem: null });
    if (this.state.making?.id === id) this.stopMaking();
    return this.here(pipelinesApi.deletePipeline(id), () => {
      const { answer, opened, making } = this.state;
      this.set({
        saving: false, making: making?.id === id ? null : making, said: `“${entry.name}” is deleted.`,
        answer: answer && { ...answer, pipelines: answer.pipelines.filter((one) => one.id !== id) },
      });
      if (opened?.id === id) this.start("site");
    }, (error) => this.set({ saving: false, problem: error }));
  };

  // ---- Making its passages ------------------------------------------------------ //

  /** Has the server make them, slice after slice, until all are there. It goes on while another room is open. */
  make = async (id: string): Promise<void> => {
    const entry = this.state.answer?.pipelines.find((one) => one.id === id);
    if (!entry || (this.state.making?.state === "going" && this.state.making.id === id)) return;
    this.stop?.abort();
    const { signal } = (this.stop = new AbortController());
    let { made, of } = entry.set;
    const tell = (patch: Partial<Making> & Pick<Making, "state">, said?: string) => {
      this.set({ making: { id, made, of, ...patch }, ...(said && { said }) });
    };
    tell({ state: "going" }, "Making the passages.");
    while (!signal.aborted) {
      let slice;
      try {
        slice = await pipelinesApi.makePassages(id, signal);
      } catch (e) {
        if (signal.aborted) return;
        const wait = e instanceof ApiError && e.status === 429 ? Number(e.details?.retry_after_s) : NaN;
        if (!(wait > 0)) return tell({ state: "failed", why: asError(e).message }, `The passages are not all made. ${asError(e).message}`);
        slice = { state: "wait" as const, made, of: of ?? 0, wait_s: wait, why: asError(e).message };
      }
      if (signal.aborted) return;
      const more = slice.made > made;
      ({ made } = slice);
      of = slice.of || of;
      this.noteSet(id, slice.state === "ready", made, of);
      const far = `${plural(made, "passage")}${of ? ` of ${of}` : ""} made.`;
      if (slice.state === "ready") {
        this.stop = null;
        return this.set({ making: null, said: `All ${plural(made, "passage")} are made.` });
      }
      if (slice.state === "no_room") return tell({ state: "no_room", why: slice.why }, `${far} ${slice.why ?? ""}`);
      if (slice.state === "wait") {
        const ms = Math.max(1, slice.wait_s) * 1000;
        tell({ state: "waiting", until: Date.now() + ms, why: slice.why }, `${far} ${slice.why ?? ""}`);
        await pause(ms, signal).catch(() => {});
        if (!signal.aborted) tell({ state: "going" });
      } else {
        tell({ state: "going" }, far);
        if (!more) await pause(NOTHING_NEW_MS, signal).catch(() => {});
      }
    }
  };

  private noteSet(id: string, ready: boolean, made: number, of: number | null) {
    const { answer } = this.state;
    if (!answer) return;
    this.set({ answer: { ...answer, pipelines: answer.pipelines.map((one) => (one.id === id ? { ...one, set: { ...one.set, state: ready ? "ready" : "making", made, of, stale: ready ? 0 : one.set.stale } } : one)) } });
  }

  stopMaking = () => {
    const { making } = this.state;
    this.stop?.abort();
    this.stop = null;
    if (making) this.set({ making: { ...making, state: "stopped", until: undefined, why: null }, said: "Stopped. What is made stays." });
  };

  // ---- Trying it ------------------------------------------------------------------ //

  /** What the pipeline would take: how many passages, how long, how many calls, and what is wrong with it. */
  check = (pipeline?: Pipeline): Promise<void> => {
    const about = pipeline ?? this.state.opened?.draft;
    if (!about) return Promise.resolve();
    this.set({ checked: { with: about, going: true, answer: null, error: null } });
    const settle = (patch: Partial<Asked<CheckedPipeline, Pipeline>>) => {
      const { checked } = this.state;
      if (checked?.with === about) this.set({ checked: { ...checked, going: false, ...patch } });
    };
    return this.here(pipelinesApi.checkPipeline(about), (answer) => settle({ answer }), (error) => settle({ error }));
  };

  type = (question: string) => this.set({ question });

  /**
   * The two pipelines that a question is tried with: as it is now, and with the change. Both over passages that are there: those
   * of the saved pipeline if they are made, else those that every question searches.
   */
  pair = (): (Pair & { own: boolean; over: "own" | "site" }) | null => {
    const { opened, answer } = this.state;
    if (!opened || !answer) return null;
    const site = insideRange(answer.server);
    const saved = opened.id !== null;
    const over = saved && this.entry()?.set.state === "ready" ? "own" : "site";
    const passages = over === "own" ? opened.before : site;
    // Nothing is changed: what there is to see is what it does otherwise than the site.
    const against = saved && !same(opened.draft, opened.before) ? "saved" : "site";
    return { against, over, now: overPassagesOf(against === "saved" ? opened.before : site, passages), then: overPassagesOf(opened.draft, passages), own: samePassages(opened.draft, passages) };
  };

  ask = (): Promise<void> => {
    const pair = this.pair();
    const question = this.state.question.trim();
    if (!pair || !question || this.state.asked?.going) return Promise.resolve();
    const about = { question, now: pair.now, then: pair.then, against: pair.against };
    this.set({ asked: { with: about, going: true, answer: null, error: null } });
    const search = (draft: Pipeline) => searchApi.searchDocuments({ query: question, draft });
    const both = Promise.all([search(about.now), same(about.now, about.then) ? null : search(about.then)]);
    const settle = (patch: Partial<QuestionTrial>, said: string) => {
      const { asked } = this.state;
      if (asked?.with === about) this.set({ asked: { ...asked, going: false, ...patch }, said });
    };
    return this.here(both, ([now, then]) => {
      const calls = [now, then].reduce((n, one) => n + (one?.spent?.calls.length ?? 0), 0);
      settle({ answer: { now: now.results, then: then?.results ?? null, calls } }, `Found ${plural((then ?? now).results.length, "passage")}.`);
    }, (error) => settle({ error }, ""));
  };

  chooseDoc = (doc: string) => this.set({ doc });

  tryCut = (doc: string): Promise<void> => {
    const draft = this.state.opened?.draft;
    if (!draft || this.state.cut?.going) return Promise.resolve();
    const { cleaning, cutting, vectors: { model } } = draft;
    const about = { doc, cleaning, cutting, model };
    this.set({ doc, cut: { with: about, going: true, answer: null, error: null } });
    const settle = (patch: Partial<CutTrial>, said: string) => {
      const { cut } = this.state;
      if (cut?.with === about) this.set({ cut: { ...cut, going: false, ...patch }, said });
    };
    return this.here(pipelinesApi.tryCut({ doc_id: doc, cleaning, cutting, ...(cutting.by === "meaning" && { model }) }), (answer) => settle({ answer }, `Cut into ${plural(answer.count, "passage")}.`), (error) => settle({ error }, ""));
  };

  findCopies = (alike: number): Promise<void> => {
    if (this.state.copies?.going) return Promise.resolve();
    this.set({ copies: { with: alike, going: true, answer: null, error: null } });
    return this.here(pipelinesApi.getCopies(alike), (answer) => this.set({ copies: { with: alike, going: false, answer, error: null }, said: `Found ${plural(answer.pairs.length + answer.left_out, "pair")}.` }),
      (error) => this.set({ copies: { with: alike, going: false, answer: null, error } }));
  };
}

/** Whether what was tried is what the pipeline says now. */
export const stillHolds = (cut: CutTrial["with"], { cleaning, cutting, vectors: { model } }: Pipeline): boolean =>
  same(cut.cleaning, cleaning) && same(cut.cutting, cutting) && (cutting.by !== "meaning" || cut.model === model); // the other ways of cutting ask no model

/** What the server found wrong with a stage of the pipeline, by the path of the setting. */
export const problemsAt = (checked: RoomState["checked"], draft: Pipeline, stage: string): CheckedPipeline["problems"] =>
  (checked?.answer && same(checked.with, draft) ? checked.answer.problems.filter(({ field }) => field.split(".")[0] === stage) : []);

/** What is worth knowing of a setting there, and keeps nothing from being used. */
export const notesAt = (checked: RoomState["checked"], draft: Pipeline, stage: string): CheckedPipeline["notes"] =>
  (checked?.answer && same(checked.with, draft) ? checked.answer.notes.filter(({ field }) => field.split(".")[0] === stage) : []);

/** The room of whoever is signed in. */
export const room = new Room();
onAccountChange(room.forget);
