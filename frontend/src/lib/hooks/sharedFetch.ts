"use client";

import * as React from "react";
import { onAccountChange } from "@/lib/auth/token";
import { asError } from "@/lib/utils/asError";

interface Progress {
  done: number;
  /** Null until the server has said. */
  total: number | null;
}

export interface SharedState<T> {
  status: "loading" | "ready" | "failed" | "cancelled";
  /** The last whole answer. It stays while a newer one is on its way, and when that one does not come. */
  value: T | null;
  progress: Progress;
  /** Why it failed. */
  error: Error | null;
}

const NOTHING_YET = { status: "loading", value: null, progress: { done: 0, total: null }, error: null } as const;

/** Everything fetched here is one account's: none of it outlasts its sign-in, and nothing on its way goes on as someone else. */
const kept = new Set<{ forget: () => void }>();
onAccountChange(() => { for (const one of kept) one.forget(); });

/**
 * Something fetched once and kept for as long as the tab is open, shared by every component
 * that uses it. `version` names what the answer depends on: it is fetched again only for
 * another version, on `reload`, or when a page is opened after a fetch that failed or was
 * cancelled. A fetch goes on when its page is left, so coming back finds it further along.
 */
export class SharedFetch<T> {
  private state: SharedState<T> = NOTHING_YET;
  private listeners = new Set<() => void>();
  private users = 0;
  /** The version asked for last, and the one `value` answers. */
  private wanted: string | null = null;
  private have: string | null = null;
  private request: AbortController | null = null;

  constructor(private readonly fetcher: (signal: AbortSignal, onProgress: (done: number, total: number) => void) => Promise<T>) {
    kept.add(this);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.state;

  /** A component uses it from now on, until it calls what this returns. */
  use(version: string): () => void {
    const opened = this.users++ === 0;
    if (version !== this.wanted) {
      this.stop();
      this.wanted = version;
      if (version === this.have) this.set({ status: "ready", error: null });
      else this.start();
    } else if (opened && (this.state.status === "failed" || this.state.status === "cancelled")) {
      this.start();
    }
    return () => { this.users--; };
  }

  reload = () => {
    if (this.wanted === null) return;
    this.stop();
    this.start();
  };

  cancel = () => {
    if (!this.request) return;
    this.stop();
    this.set({ status: this.wanted === this.have ? "ready" : "cancelled" });
  };

  forget() {
    this.stop();
    this.wanted = this.have = null;
    this.set(NOTHING_YET);
  }

  private stop() {
    this.request?.abort();
    this.request = null;
  }

  private start() {
    const request = (this.request = new AbortController());
    const version = this.wanted;
    const settle = (patch: Partial<SharedState<T>>) => {
      if (request.signal.aborted) return;
      this.request = null;
      if (patch.status === "ready") this.have = version;
      this.set(patch);
    };
    this.set({ status: "loading", progress: NOTHING_YET.progress, error: null });
    this.fetcher(request.signal, (done, total) => this.set({ progress: { done, total } })).then(
      (value) => settle({ status: "ready", value }),
      (e) => settle({ status: "failed", error: asError(e) }),
    );
  }

  private set(patch: Partial<SharedState<T>>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/** `shared` for as long as the component is there. A null `version`: what to ask for is not known yet. */
export function useSharedFetch<T>(shared: SharedFetch<T>, version: string | null): SharedState<T> {
  const state = React.useSyncExternalStore(shared.subscribe, shared.getSnapshot, shared.getSnapshot);
  React.useEffect(() => (version === null ? undefined : shared.use(version)), [shared, version]);
  return state;
}
