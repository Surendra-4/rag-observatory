"use client";

import * as React from "react";
import { statusApi } from "@/lib/api";
import { useAsk } from "@/lib/ask/AskContext";
import { holdsWork, untilAnswered, uploadsFor, type Batch, type UploadsManager } from "./manager";

const UploadsContext = React.createContext<UploadsManager | null>(null);

/**
 * Keeps the files `account` is adding going on every page of the site, the
 * public ones included, for as long as they stay signed in. When another
 * account or nobody is signed in, that queue stops: what had not gone is kept
 * to show its owner once they are back. While this tab still holds files the
 * server has not taken over, leaving the page asks first.
 */
export function UploadsProvider({ account, children }: { account: string | null; children: React.ReactNode }) {
  const manager = React.useMemo(() => (account ? uploadsFor(account) : null), [account]);
  const batches = useBatches(manager);

  React.useEffect(() => {
    if (!manager) return;
    manager.start();
    const left = new AbortController();
    // Only a server that runs jobs has any to show after a reload. Nothing is said while it does not answer: it is asked again.
    untilAnswered(() => statusApi.getStatus(left.signal), left.signal).then(
      (s) => { if (!s.hosted && !left.signal.aborted) void manager.restore(); },
      () => {}, // left, or refused: then there is nothing that this person may see
    );
    return () => {
      left.abort();
      void manager.stop();
    };
  }, [manager]);

  const holding = batches.some(holdsWork);
  React.useEffect(() => {
    if (!holding) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // older browsers ask only when this is set
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [holding]);

  return <UploadsContext.Provider value={manager}>{children}</UploadsContext.Provider>;
}

/** The signed-in person's queue. Only for what is shown to someone signed in. */
export function useUploads(): UploadsManager {
  const manager = React.useContext(UploadsContext);
  if (!manager) throw new Error("useUploads must be used within <UploadsProvider> with someone signed in");
  return manager;
}

/** The signed-in person's queue, or null when nobody is signed in. */
export function useOptionalUploads(): UploadsManager | null {
  return React.useContext(UploadsContext);
}

const NONE: Batch[] = [];
const nothing = () => () => {};
const none = () => NONE;

/** The batches on their way, kept current: none without a queue. */
export function useBatches(manager: UploadsManager | null): Batch[] {
  return React.useSyncExternalStore(manager?.subscribe ?? nothing, manager?.getSnapshot ?? none, manager?.getSnapshot ?? none);
}

/** Reads the library again whenever files arrive. Goes where the library is kept (inside the Ask provider). */
export function LibraryFollowsUploads() {
  const manager = useOptionalUploads();
  const { refreshLibrary } = useAsk();
  React.useEffect(() => manager?.whenAdded(refreshLibrary), [manager, refreshLibrary]);
  return null;
}
