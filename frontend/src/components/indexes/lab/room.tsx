"use client";

import * as React from "react";
import type { PassageVectors } from "@/lib/api/lab";
import { onAccountChange } from "@/lib/auth/token";
import { useLabVectors } from "@/lib/hooks/useLabVectors";
import { createLab, type Benchmark, type BuildRequest, type Lab, type LabIndex } from "@/lib/lab/client";
import type { Projection } from "@/lib/lab/pca";
import { fitParams, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { Hit, IndexKind, SearchStep } from "@/lib/lab/types";
import { count } from "@/lib/usage";
import { plural } from "@/lib/utils/format";
import { calledFor, planOf } from "./plan";

/** An index the person built in this tab. */
export type RoomIndex = LabIndex & {
  /** What it is called everywhere in the room: "Graph, 16 links", or "Your own: graph + compressed". */
  name: string;
  /** Its latest benchmark, if it was measured since it was built. */
  benchmark: Benchmark | null;
};

/** What the map shows beside the passages: one question with what was found, and one index's inside. */
export type Shown = {
  question: null | {
    text: string;
    /** From `placeOnMap`. */
    at: { x: number; y: number };
    /** What the index returned, best first. */
    found: Hit[];
    /** What the exact scan returned. */
    truth: Hit[];
    /** The index's own steps, when the search was run with `explain`. */
    steps?: SearchStep[];
  };
  /** The index whose cells or links are drawn; null for none. */
  indexId: string | null;
};

export type LabRoomValue = {
  /** "empty": signed in but no passages yet. "ready": `data`, `lab` and the exact scan are there. */
  status: "loading" | "empty" | "ready" | "failed";
  error: Error | null;
  retry(): void;
  /** The person's passages and their vectors (from useLabVectors). Never write to it. */
  data: PassageVectors | null;
  /** Loaded with `data.vectors`. It belongs to the tab, so indexes survive scrolling, re-rendering and a look at another room. */
  lab: Lab | null;
  /** The map of `data.vectors`; null until it is drawn. */
  projection: Projection | null;
  /** Newest first. The exact scan is not in this list: it is always there, as `exact`. */
  indexes: RoomIndex[];
  /** The exact scan over the same vectors: the truth every index is measured against. Null until ready. */
  exact: RoomIndex | null;
  /**
   * What is being built now, if anything (one build at a time). `turn`: false while it waits for a benchmark or a stress
   * test, which must not run at the same time.
   */
  building: null | { kind: RoomIndex["kind"]; progress: number; turn: boolean };
  /** Resolves with the new index, or null when the build was stopped. Rejects with an Error to show. The new index is on the map, unless a question is. */
  build(request: BuildRequest): Promise<RoomIndex | null>;
  stopBuild(): void;
  remove(id: string): void;
  setBenchmark(id: string, benchmark: Benchmark): void;
  shown: Shown;
  /**
   * What is left out stays as it is. Only the question goes when another index is shown without one: what was found,
   * and the steps, belong to the index that was searched.
   */
  show(next: Partial<Shown>): void;
};

/** What changed when indexes went: the person's files, or the model that turns them into vectors. */
type Change = "files" | "model";

/** Why indexes went, as a sentence about it begins. */
export const CHANGED: Readonly<Record<Change, string>> = { files: "Your files changed", model: "The embedding model changed" };

/** An index that went with the vectors it was built over: enough to name it, and to build it again. */
type Dropped = Pick<RoomIndex, "name" | "kind" | "seed"> & {
  /** Its build and its search settings. */
  params: Readonly<Record<string, number>>;
};

type State = Pick<LabRoomValue, "error" | "data" | "lab" | "projection" | "indexes" | "exact" | "building" | "shown"> & {
  /** Newest first. */
  dropped: Dropped[];
  /** Why the latest of them went. */
  changed: Change;
};

const NOTHING: State = {
  error: null, data: null, lab: null, projection: null, indexes: [], exact: null, building: null, shown: { question: null, indexId: null },
  dropped: [], changed: "files",
};

/** Whether an index has an inside to draw on the map: cells, links or the leaves of its trees. Short forms have no place on it. */
export function hasInside({ kind, params }: Pick<RoomIndex, "kind" | "params">): boolean {
  const plan = planOf({ kind, params });
  return plan ? plan.sort !== null || plan.visit === "graph" : kind === "trees";
}

/** The number that says most about an index of each kind, as it reads after its name. One of "Your own" is named after its parts alone. */
const NAMED_AFTER: Partial<Record<IndexKind, (params: Readonly<Record<string, number>>) => string>> = {
  ivf: ({ nlist }) => plural(nlist, "cell"),
  trees: ({ n_trees }) => plural(n_trees, "tree"),
  imi: ({ imi_bits }) => plural(4 ** imi_bits, "cell"),
  ivfhnsw: ({ nlist }) => plural(nlist, "cell"),
  hnsw: ({ M }) => plural(M, "link"),
  sq: ({ sq_bits }) => plural(sq_bits, "bit"),
  pq: ({ m }) => plural(m, "part"),
  opq: ({ m }) => plural(m, "part"),
  lsh: ({ lsh_bits }) => plural(lsh_bits, "bit"),
  ivfpq: ({ nlist }) => plural(nlist, "cell"),
  hnswpq: ({ M }) => plural(M, "link"),
  opqivfpq: ({ nlist }) => plural(nlist, "cell"),
};

/**
 * The person's lab and what they built in it. It belongs to the tab and not to a page, so an index is still there after
 * a look at another room, and one that is being built goes on meanwhile. Nothing starts before the room is first opened.
 */
class Room {
  private state = NOTHING;
  private readonly listeners = new Set<() => void>();
  /** One for good: it never gives an id twice, so an id from before the files changed cannot mean another index now. */
  private readonly lab = createLab();
  /** How often passages were loaded. What was begun before the latest time must not change what came after. */
  private loads = 0;
  private underWay: { stop: AbortController; index: Dropped } | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.state;

  /** Use these passages from now on. The same ones again change nothing. */
  take = (data: PassageVectors): void => {
    if (data !== this.state.data) void this.load(data);
  };

  /** Load the same passages again, after the lab could not take them. */
  again = (): void => {
    if (this.state.data) void this.load(this.state.data);
  };

  forget(): void {
    this.loads++;
    this.lab.close();
    this.set(NOTHING);
  }

  stopBuild = (): void => this.underWay?.stop.abort();

  remove = (id: string): void => {
    const { indexes, shown } = this.state;
    if (!indexes.some((index) => index.id === id)) return;
    this.lab.drop(id);
    this.set({ indexes: indexes.filter((index) => index.id !== id), shown: shown.indexId === id ? NOTHING.shown : shown });
  };

  setBenchmark = (id: string, benchmark: Benchmark): void => {
    const { indexes, exact } = this.state;
    const measured = (index: RoomIndex): RoomIndex => (index.id === id ? { ...index, benchmark } : index);
    this.set({ indexes: indexes.map(measured), exact: exact && measured(exact) });
  };

  show = (next: Partial<Shown>): void => {
    const { shown } = this.state;
    const indexId = next.indexId === undefined ? shown.indexId : next.indexId;
    const kept = indexId === shown.indexId ? shown.question : null;
    this.set({ shown: { indexId, question: next.question === undefined ? kept : next.question } });
  };

  /**
   * Builds what was dropped over the passages of now, the oldest first. The settings are the same as far as the passages
   * allow: there may be fewer of them than there were cells. Stopping one leaves the rest.
   */
  buildAgain = async (): Promise<void> => {
    for (let gone = this.state.dropped.at(-1); gone && this.state.data; gone = this.state.dropped.at(-1)) {
      const { kind, seed } = gone;
      const { count, dim } = this.state.data.vectors;
      const built = await this.build({ kind, seed, params: fitParams(recipeFor(kind), count, dim, {}, gone.params) }, gone);
      if (!built) return;
      this.set({ dropped: this.state.dropped.filter((one) => one !== gone) });
    }
  };

  letGo = (): void => this.set({ dropped: [] });

  /** `gone`: the dropped index that this one takes the place of. */
  build = async ({ kind, seed = 1, params: chosen }: BuildRequest, gone?: Dropped): Promise<RoomIndex | null> => {
    const { data, exact, building } = this.state;
    if (!data || !exact) throw new Error("Your passages are not all here yet. Try again in a moment.");
    if (building) throw new Error("One index is built at a time. Wait for that one, or stop it first.");
    const load = this.loads;
    const stop = new AbortController();
    const params = suggestedParams(recipeFor(kind), data.vectors.count, data.vectors.dim, chosen);
    this.underWay = { stop, index: gone ?? { name: this.nameFor(kind, params), kind, seed, params } };
    this.set({ building: { kind, progress: 0, turn: false } });
    try {
      const built = await this.lab.build({ kind, seed, params }, {
        signal: stop.signal,
        onProgress: (done) => {
          const progress = Math.floor(done * 100) / 100; // a hundred steps are enough to draw it
          const { building: shown } = this.state;
          if (!shown?.turn || progress !== shown.progress) this.setIn(load, { building: { kind, progress, turn: true } });
        },
      });
      const index: RoomIndex = { ...built, name: this.nameFor(kind, built.params), benchmark: null };
      const { indexes, shown } = this.state;
      // It shows itself on the map, unless a question someone asked meanwhile is there.
      const next = hasInside(index) && !shown.question ? { question: null, indexId: index.id } : shown;
      this.setIn(load, { indexes: [index, ...indexes], building: null, shown: next });
      count("index_built", { kind, n: data.vectors.count, ms: built.buildMs });
      return load === this.loads ? index : null;
    } catch (error) {
      this.setIn(load, { building: null });
      if ((error as Error)?.name === "AbortError") return null;
      throw error;
    }
  };

  private async load(data: PassageVectors): Promise<void> {
    const load = ++this.loads;
    const { data: before, indexes, building, dropped } = this.state;
    const changed = data === before ? this.state.changed : before && before.model !== data.model ? "model" : "files";
    const built = indexes.map(({ name, kind, seed, params, settings }): Dropped => ({ name, kind, seed, params: { ...params, ...settings } }));
    const halfBuilt = building && this.underWay ? [this.underWay.index] : [];
    this.lab.close();
    this.set({ ...NOTHING, data, dropped: [...new Set([...halfBuilt, ...built, ...dropped])], changed });
    if (!data.vectors.count) return;
    try {
      await this.lab.load(data.vectors);
      await Promise.all([
        this.lab.project().then((projection) => this.setIn(load, { projection })),
        this.lab.build({ kind: "flat" }).then((exact) => this.setIn(load, { lab: this.lab, exact: { ...exact, name: recipeFor("flat").name, benchmark: null } })),
      ]);
    } catch (error) {
      if (load !== this.loads) return;
      this.loads++; // the other half may still arrive, and is of no use alone
      this.set({ lab: null, exact: null, projection: null, error: error as Error });
    }
  }

  /** A name nothing else in the room has. */
  private nameFor(kind: IndexKind, params: Readonly<Record<string, number>>): string {
    const name = [calledFor(kind, params), NAMED_AFTER[kind]?.(params)].filter(Boolean).join(", ");
    const taken = this.state.indexes.map((index) => index.name);
    let free = name;
    for (let n = 2; taken.includes(free); n++) free = `${name} (${n})`;
    return free;
  }

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** The same, unless other passages have been loaded since. */
  private setIn(load: number, patch: Partial<State>): void {
    if (load === this.loads) this.set(patch);
  }
}

const room = new Room();
const useRoom = () => React.useSyncExternalStore(room.subscribe, room.getSnapshot, room.getSnapshot);
// It holds one person's passages, so it does not outlast their sign-in.
onAccountChange(() => room.forget());

export const LabRoomContext = React.createContext<LabRoomValue | null>(null);

/** What the sections of the Indexes room share: the person's vectors, the lab, and what they built and measured in it. */
export function LabRoomProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { data, status, error, reload } = useLabVectors();
  const state = useRoom();
  // Nothing to clean up: leaving the page is no reason to lose what was built.
  React.useEffect(() => { if (data) room.take(data); }, [data]);

  const value = React.useMemo<LabRoomValue>(() => {
    const { error: refusal, dropped: _dropped, changed: _changed, ...rest } = state;
    const { build, stopBuild, remove, setBenchmark, show } = room;
    const at = (now: LabRoomValue["status"], why: Error | null = null, retry = reload): LabRoomValue =>
      ({ ...rest, status: now, error: why, retry, build, stopBuild, remove, setBenchmark, show });
    if (refusal) return at("failed", refusal, room.again);
    if (state.exact) return at("ready");
    if (state.data?.vectors.count) return at("loading"); // they are here, and on their way into the lab
    if (status === "failed") return at("failed", error);
    if (status === "cancelled") return at("failed", new Error("Reading your passages was stopped."));
    return at(status === "ready" && state.data ? "empty" : "loading");
  }, [state, status, error, reload]);

  return <LabRoomContext.Provider value={value}>{children}</LabRoomContext.Provider>;
}

/** Throws outside the provider. */
export function useLabRoom(): LabRoomValue {
  const value = React.useContext(LabRoomContext);
  if (!value) throw new Error("useLabRoom needs a LabRoomProvider around it.");
  return value;
}

/** The indexes that went because the vectors under them changed, newest first, until they are built again or let go. */
export function useDropped(): { dropped: Dropped[]; changed: Change; buildAgain: () => Promise<void>; letGo: () => void } {
  const { dropped, changed } = useRoom();
  return { dropped, changed, buildAgain: room.buildAgain, letGo: room.letGo };
}
