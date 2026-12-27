"use client";

import * as React from "react";
import { ApiError, budgetApi, pipelinesApi } from "@/lib/api";
import type { SavedPipeline } from "@/lib/api/pipelines";
import { useHasPipelines } from "@/lib/serverSays";
import { asError } from "@/lib/utils/asError";

/** What a saved turn notes of the pipeline it was asked through. The name is the one it had then, for when it is gone. */
export interface AskedThrough {
  id: string;
  name: string;
}

/**
 * The pipelines of this account, as the box to ask in needs them. Which one is in use is kept by the server and nowhere in the
 * browser. A choice counts at once, for the next question, and is handed to the server meanwhile.
 */
export interface OwnPipelines {
  /** Null until they are known, and for good on a server without pipelines. */
  list: readonly SavedPipeline[] | null;
  /** The one that the next question goes through. Null: as the site does it. */
  inUse: SavedPipeline | null;
  /** The name of the one that was in use until it was found deleted. Said until the next question. */
  lost: string | null;
  /** They could not be read, or the server did not keep the choice: why, in words for a person. */
  problem: { of: "reading" | "choosing"; message: string } | null;
  /** How many calls to the chat model this account has left today. Null: there is no limit, or the server has not said. */
  left: number | null;
  /** Null: as the site does it. */
  choose: (id: string | null) => void;
  /** Reads them again, unless that is under way. */
  read: () => Promise<void>;
  /** The Ask room is left. Another room can change them, so a question asked from there reads them first. */
  leave: () => void;
  /** What a question asked at this moment goes through. A promise while they are being read. */
  next: () => SavedPipeline | null | Promise<SavedPipeline | null>;
  /** The server refused a question, because this one is gone. */
  gone: (id: string) => void;
  /** Another question is asked: what was said of a deleted one has been read. */
  heard: () => void;
  /** What an answer said is left today. */
  tell: (left: number | null) => void;
}

type State = Pick<OwnPipelines, "lost" | "problem" | "left"> & { list: SavedPipeline[] | null; using: string | null };

const NOTHING: State = { list: null, using: null, lost: null, problem: null, left: null };

/** How often a choice is made again on what the server has now, when another tab was quicker. */
const TRIES = 3;

/** The server's answer for a pipeline that is not there. */
export const isNoSuchPipeline = (e: unknown): boolean => e instanceof ApiError && e.status === 404 && e.code === "not_found" && !e.details?.field;

/** The pipelines of `userId`. Nothing is asked before the server has said that it has any. */
export function useOwnPipelines(userId: string | null): OwnPipelines {
  const there = useHasPipelines() === true && userId !== null;
  const [state, setState] = React.useState(NOTHING);
  const [own] = React.useState(() => new Own(setState));
  const next = React.useCallback(() => (there ? own.next() : null), [there, own]);
  const read = React.useCallback(() => (there ? own.read() : Promise.resolve()), [there, own]);
  const { list, using, lost, problem, left } = there ? state : NOTHING;
  return React.useMemo(
    () => ({ list, lost, problem, left, inUse: list?.find((one) => one.id === using) ?? null, next, read, leave: own.leave, choose: own.choose, gone: own.gone, heard: own.heard, tell: own.tell }),
    [list, using, lost, problem, left, next, read, own],
  );
}

class Own {
  private state = NOTHING;
  private reading: Promise<void> | null = null;
  /** What the server is asked, one after the other: a list that was on its way must not undo a choice made meanwhile. */
  private last: Promise<void> = Promise.resolve();
  /** The server does not have the last choice, or not yet: what it says is in use does not count until it has. */
  private unsettled = false;
  private stale = true;

  constructor(private readonly changed: (state: State) => void) {}

  private set(news: Partial<State>) {
    this.state = { ...this.state, ...news };
    this.changed(this.state);
  }

  private named = (id: string | null) => this.state.list?.find((one) => one.id === id) ?? null;

  private inTurn = (job: () => Promise<void>): Promise<void> => (this.last = this.last.then(job));

  next = (): ReturnType<OwnPipelines["next"]> => {
    const chosen = () => this.named(this.state.using);
    if (this.unsettled) return chosen(); // the person has just said it
    return this.reading || this.stale ? this.read().then(chosen) : chosen();
  };

  leave = () => { this.stale = true; };

  read = (): Promise<void> => {
    this.stale = false;
    this.reading ??= this.inTurn(async () => {
      try {
        this.take((await pipelinesApi.getPipelines()).pipelines);
        if (this.state.problem?.of === "reading") this.set({ problem: null });
        // Only a hint, so nobody is told where it does not come.
        // Where the model is not offered there is no "today" to speak of: the refusal says why when something is asked.
        if (this.state.list!.length) budgetApi.getBudget().then(({ yours, why }) => this.tell(why ? null : yours?.questions?.left ?? null), () => {});
      } catch (e) {
        this.set({ problem: { of: "reading", message: asError(e).message } });
      }
      this.reading = null;
      if (this.unsettled) void this.inTurn(this.settle);
    });
    return this.reading;
  };

  /** A list from the server, in place of the last one. */
  private take(list: SavedPipeline[]) {
    const has = (id: string) => list.some((one) => one.id === id);
    const before = this.named(this.state.using);
    const wanted = this.unsettled ? this.state.using : list.find((one) => one.in_use)?.id ?? null;
    const using = wanted !== null && has(wanted) ? wanted : null;
    if (using !== wanted) this.unsettled = false;
    this.set({ list, using, ...(before && using === null && !has(before.id) && { lost: before.name }) });
  }

  choose = (id: string | null) => {
    if (id === this.state.using) return;
    this.unsettled = true;
    this.set({ using: id, lost: null, problem: null });
    void this.inTurn(this.settle);
  };

  /** Brings what the server has in use to what is chosen here. */
  private settle = async () => {
    try {
      for (let tries = 1; this.unsettled;) {
        const { using, list } = this.state;
        const on = list?.find((one) => one.in_use) ?? null;
        const entry = this.named(using) ?? on;
        if (!entry || (on?.id ?? null) === using) {
          this.unsettled = false;
          break;
        }
        try {
          const now = await pipelinesApi.changePipeline(entry.id, { rev: entry.rev, in_use: using !== null });
          this.set({ list: this.state.list!.map((one) => (one.id === now.id ? now : using === null ? one : { ...one, in_use: false })) });
        } catch (e) {
          if (isNoSuchPipeline(e)) this.gone(entry.id);
          // Its settings or its name were changed in another tab. That is no reason not to use it.
          else if (e instanceof ApiError && e.code === "changed_elsewhere" && tries++ < TRIES) this.take((await pipelinesApi.getPipelines()).pipelines);
          else throw e;
        }
      }
      if (this.state.problem?.of === "choosing") this.set({ problem: null });
    } catch (e) {
      this.set({ problem: { of: "choosing", message: asError(e).message } });
    }
  };

  gone = (id: string) => {
    const one = this.named(id);
    if (!one) return;
    const used = this.state.using === id;
    if (used) this.unsettled = false;
    this.set({ list: this.state.list!.filter((other) => other.id !== id), ...(used && { using: null, lost: one.name }) });
  };

  heard = () => { if (this.state.lost !== null) this.set({ lost: null }); };

  tell = (left: number | null) => { if (left !== this.state.left) this.set({ left }); };
}
