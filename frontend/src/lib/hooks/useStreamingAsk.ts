"use client";

import { useCallback, useRef, useState } from "react";
import { ApiError, askApi, type AskMetrics, type AskRequest, type RetrievalResult } from "@/lib/api";
import { UNREACHABLE } from "@/lib/api/client";
import { addSteps, type StepsSoFar } from "@/lib/api/steps";

type StreamState = "idle" | "streaming" | "done" | "error";

/** Why an answer is not whole: the model ran out of room, or it was stopped before its end. */
export type CutShort = "room" | "stopped";

/** An answer as it was left: finished or stopped, or failed with `errorMessage`. */
interface FinishedAnswer {
  answer: string;
  sources: RetrievalResult[];
  searchQuery: string | null;
  errorMessage: string | null;
  cutShort: CutShort | null;
}

interface UseStreamingAskResult {
  state: StreamState;
  answer: string;
  sources: RetrievalResult[];
  /** What the server searched for; differs from the question for a follow-up. */
  searchQuery: string | null;
  /** How it was made, as far as it has got. The server keeps none of it: null for an answer kept from before. */
  steps: StepsSoFar | null;
  metrics: AskMetrics | null;
  errorMessage: string | null;
  /** The answer stops early, which its words alone do not show. */
  cutShort: CutShort | null;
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
  const [steps, setSteps] = useState<StepsSoFar | null>(null);
  const [metrics, setMetrics] = useState<AskMetrics | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cutShort, setCutShort] = useState<CutShort | null>(null);
  const [cutOff, setCutOff] = useState(false);
  const ctrlRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    if (!ctrlRef.current) return;
    ctrlRef.current.abort();
    ctrlRef.current = null;
    setCutShort("stopped");
    setState((s) => (s === "streaming" ? "done" : s));
  }, []);

  const reset = useCallback(() => {
    cancel();
    setAnswer("");
    setSources([]);
    setSearchQuery(null);
    setSteps(null);
    setMetrics(null);
    setErrorMessage(null);
    setCutShort(null);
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
      setCutShort(saved.cutShort);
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
        let ended = false; // the server finished the answer, or said what went wrong
        for await (const evt of askApi.streamAsk({ ...req, return_steps: true }, ctrl.signal)) {
          if (ctrl.signal.aborted) break;
          switch (evt.type) {
            case "sources":
              setSources(evt.sources);
              setSearchQuery(evt.search_query ?? null);
              break;
            case "steps":
              setSteps((soFar) => addSteps(soFar, evt.steps));
              break;
            case "token":
              accumulated += evt.token;
              // Functional updater so React batches without dropping tokens.
              setAnswer((prev) => prev + evt.token);
              break;
            case "done":
              ended = true;
              ctrlRef.current = null; // nothing is left to stop
              setMetrics(evt.metrics);
              setCutShort(evt.cut_short ? "room" : null);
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
              ended = true;
              setErrorMessage(evt.message);
              setState("error");
              break;
          }
        }
        // The stream closed without the server's own end: these words are not all of it.
        if (!ended && !ctrl.signal.aborted) {
          setCutShort("stopped");
          setCutOff(true);
          setState("done");
        }
      } catch (e) {
        if (ctrl.signal.aborted) return; // cancel() has said so already
        setCutOff(!(e instanceof ApiError));
        if ((e as Error)?.name === "AbortError") {
          setCutShort("stopped");
          setState("done");
        } else {
          setErrorMessage(e instanceof ApiError ? e.message : UNREACHABLE);
          setState("error");
        }
      } finally {
        if (ctrlRef.current === ctrl) ctrlRef.current = null;
      }
    },
    [reset]
  );

  return {
    state,
    answer,
    sources,
    searchQuery,
    steps,
    metrics,
    errorMessage,
    cutShort,
    cutOff,
    start,
    cancel,
    reset,
    restore,
  };
}
