"use client";

import * as React from "react";
import { labApi } from "@/lib/api";
import type { PassageVectors } from "@/lib/api/lab";
import { useAsk } from "@/lib/ask/AskContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { SharedFetch, useSharedFetch, type SharedState } from "./sharedFetch";

const shared = new SharedFetch<PassageVectors>((signal, onProgress) => labApi.getAllVectors({ signal, onProgress }));

export interface LabVectors extends Omit<SharedState<PassageVectors>, "value"> {
  /**
   * Every passage with its vector, once they are all here. When the person's files change, the
   * set from before stays until the new one is whole: a new object, so `data` tells them apart.
   * It is shared by every page: read it, never write to it or hand its memory to a worker.
   */
  data: PassageVectors | null;
  /** Stop reading. What is on its way is dropped; `reload` starts again. */
  cancel: () => void;
  /** Read them again: after a failure or a cancel, or for a change made on another device. */
  reload: () => void;
}

/**
 * The passages this person can search, as vectors for the index lab. Read once and kept
 * while the tab is open, and read again when their files change, which the app knows from
 * the list of files it keeps (`useAsk().library`): that is read anew after every upload,
 * pasted text and delete. A file that is cut anew keeps its id and can keep its number of
 * passages, but not the time it was added. While that list has never been read because the
 * server did not give it, this has failed too.
 */
export function useLabVectors(): LabVectors {
  const account = useAuth().user?.id ?? null;
  const { library, libraryError, refreshLibrary } = useAsk();
  const version = React.useMemo(
    () => (account && library ? `${account} ${library.map((d) => `${d.doc_id}:${d.chunk_count}:${d.added_at ?? ""}`).sort().join(" ")}` : null),
    [account, library],
  );
  const state = useSharedFetch(shared, version);
  return React.useMemo(() => {
    const { value, ...rest } = state;
    const reload = () => {
      if (libraryError) void refreshLibrary();
      shared.reload();
    };
    // Not to know which files there are is no reason to say that there are none.
    const unlisted = !library && libraryError ? { status: "failed", error: libraryError } as const : null;
    return { ...rest, ...unlisted, data: value, cancel: shared.cancel, reload };
  }, [state, library, libraryError, refreshLibrary]);
}
