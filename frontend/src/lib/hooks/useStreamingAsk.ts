"use client";

import { useCallback, useRef, useState } from "react";
import { ApiError, askApi, type AskMetrics, type AskRequest, type RetrievalResult } from "@/lib/api";

export type StreamState = "idle" | "streaming" | "done" | "error";

/** An answer as it was left: finished or stopped, or failed with `errorMessage`. */
export interface FinishedAnswer {
  answer: string;
  sources: RetrievalResult[];
  searchQuery: string | null;
  errorMessage: string | null;
}

export interface UseStreamingAskResult {
  state: StreamState;
  answer: string;
  sources: RetrievalResult[];
  /** What the server searched for; differs from the question for a follow-up. */
  searchQuery: string | null;
  metrics: AskMetrics | null;
  errorMessage: string | null;
  /**
   * The connection broke before the answer was finished: not a Stop, and not
   * something the server said. A page that is being left does this to it.
   */
  cutOff: boolean;
  start: (req: AskRequest) => Promise<void>;
  cancel: () => void;
  reset: () => void;
  /** Show an answer kept from before, without asking anything. */
  restore: (saved: FinishedAnswer) => void;
}

/**
 * Hook around `streamAsk` that aggregates SSE events into local state.
 *
 * Reset semantics: each `start()` call resets state before opening a new
 * connection. `cancel()` aborts the in-flight stream without altering
 * the displayed answer (lets the user keep what was generated so far).
 */
export function useStreamingAsk(): UseStreamingAskResult {
  const [state, setState] = useState<StreamState>("idle");
  const [answer, setAnswer] = useState("");
  const [sources, setSources] = useState<RetrievalResult[]>([]);
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<AskMetrics | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cutOff, setCutOff] = useState(false);
  const ctrlRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    ctrlRef.current?.abort();
    ctrlRef.current = null;
    setState((s) => (s === "streaming" ? "done" : s));
  }, []);

  const reset = useCallback(() => {
    cancel();
    setAnswer("");
    setSources([]);
    setSearchQuery(null);
    setMetrics(null);
    setErrorMessage(null);
    setCutOff(false);
    setState("idle");
  }, [cancel]);

  const restore = useCallback(
    (saved: FinishedAnswer) => {
      reset();
      setAnswer(saved.answer);
      setSources(saved.sources);
      setSearchQuery(saved.searchQuery);
      setErrorMessage(saved.errorMessage);
      setState(saved.errorMessage === null ? "done" : "error");
    },
    [reset]
  );

  const start = useCallback(
    async (req: AskRequest) => {
      reset();
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      setState("streaming");

      try {
        let accumulated = "";
        for await (const evt of askApi.streamAsk({ ...req, stream: true }, ctrl.signal)) {
          if (ctrl.signal.aborted) break;
          switch (evt.type) {
            case "sources":
              setSources(evt.sources);
              setSearchQuery(evt.search_query ?? null);
              break;
            case "token":
              accumulated += evt.token;
              // Functional updater so React batches without dropping tokens.
              setAnswer((prev) => prev + evt.token);
              break;
            case "done":
              setMetrics(evt.metrics);
              // The final answer in `done` is authoritative — but only
              // update if it materially differs (it always should match
              // accumulated tokens; this is a safety net).
              if (evt.answer && evt.answer !== accumulated) {
                setAnswer(evt.answer);
              }
              // The server always emits `done` after an `error` (e.g. the LLM
              // was unreachable but retrieval succeeded). Never let `done`
              // clobber an error state, or the failure is silently swallowed
              // and the user sees an empty answer with no explanation.
              setState((s) => (s === "error" ? "error" : "done"));
              break;
            case "error":
              setErrorMessage(evt.message);
              setState("error");
              break;
          }
        }
        // If the stream ended without an explicit done/error, mark done.
        setState((s) => (s === "streaming" ? "done" : s));
      } catch (e) {
        setCutOff(!ctrl.signal.aborted && !(e instanceof ApiError));
        if ((e as Error)?.name === "AbortError") {
          setState("done");
        } else {
          setErrorMessage((e as Error)?.message ?? String(e));
          setState("error");
        }
      } finally {
        ctrlRef.current = null;
      }
    },
    [reset]
  );

  return {
    state,
    answer,
    sources,
    searchQuery,
    metrics,
    errorMessage,
    cutOff,
    start,
    cancel,
    reset,
    restore,
  };
}
