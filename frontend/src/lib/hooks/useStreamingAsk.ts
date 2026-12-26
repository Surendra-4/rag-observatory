"use client";

import { useCallback, useRef, useState } from "react";
import { ApiError, askApi, type AskMetrics, type AskRequest, type RetrievalResult, type Spent } from "@/lib/api";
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

/** How long a question waits for a call to the chat model at a time, and how often. After that it is told what the server says. */
const PATIENCE_S = 120;
const WAITS = 3;

/** In how many seconds a question is asked again that the server has no call to the chat model for right now. Null: not by itself. */
function comesBackIn({ code, details }: { code?: string; details?: Record<string, unknown> | null }, waited: number): number | null {
  const seconds = details?.retry_after_s;
  return code === "not_now" && typeof seconds === "number" && seconds <= PATIENCE_S && waited < WAITS ? seconds : null;
}

/** Over early when `signal` says so. */
const pause = (seconds: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, seconds * 1000);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

interface UseStreamingAskResult {
  state: StreamState;
  answer: string;
  sources: RetrievalResult[];
  /** What the server searched for; differs from the question for a follow-up. */
  searchQuery: string | null;
  /** How it was made, as far as it has got. The server keeps none of it: null for an answer kept from before. */
  steps: StepsSoFar | null;
  metrics: AskMetrics | null;
  /** What it took. Null where the server does not say. */
  spent: Spent | null;
  errorMessage: string | null;
  /** The answer stops early, which its words alone do not show. */
  cutShort: CutShort | null;
  /**
   * The connection broke before the answer was finished: not a Stop, and not
   * something the server said. A page that is being left does this to it.
   */
  cutOff: boolean;
  /** There is no call to the chat model left for the moment: when it is asked again by itself, in milliseconds since 1970. */
  asksAgainAt: number | null;
  /** About how many seconds the answer waits for its turn at the chat model. Null: it does not wait. */
  waitsFor: number | null;
  /** `otherwise`: what is asked in its place after a refusal, if anything. */
  start: (req: AskRequest | Promise<AskRequest>, otherwise?: (refusal: ApiError) => AskRequest | null) => Promise<void>;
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
  const [spent, setSpent] = useState<Spent | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cutShort, setCutShort] = useState<CutShort | null>(null);
  const [cutOff, setCutOff] = useState(false);
  const [asksAgainAt, setAsksAgainAt] = useState<number | null>(null);
  const [waitsFor, setWaitsFor] = useState<number | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    if (!ctrlRef.current) return;
    ctrlRef.current.abort();
    ctrlRef.current = null;
    setAsksAgainAt(null);
    setWaitsFor(null);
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
    setSpent(null);
    setErrorMessage(null);
    setCutShort(null);
    setCutOff(false);
    setWaitsFor(null);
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
    async (asked: AskRequest | Promise<AskRequest>, otherwise?: (refusal: ApiError) => AskRequest | null) => {
      reset();
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      setState("streaming");

      /** Asks once. In how many seconds to ask again; null when that was the end of it. */
      const ask = async (req: AskRequest, waited: number): Promise<number | null> => {
        let accumulated = "";
        let ended = false; // the server finished the answer, or said what went wrong
        let wait: number | null = null;
        let first = true; // what the try before it had found stays until this one has
        for await (const evt of askApi.streamAsk({ ...req, return_steps: true }, ctrl.signal)) {
          if (ctrl.signal.aborted) break;
          setWaitsFor(evt.type === "waiting" ? evt.wait_s : null);
          switch (evt.type) {
            case "sources":
              setSources(evt.sources);
              setSearchQuery(evt.search_query ?? null);
              break;
            case "steps":
              setSteps(first ? addSteps(null, evt.steps) : (soFar) => addSteps(soFar, evt.steps));
              first = false;
              break;
            case "token":
              accumulated += evt.token;
              // Functional updater so React batches without dropping tokens.
              setAnswer((prev) => prev + evt.token);
              break;
            case "done":
              ended = true;
              if (wait !== null) break;
              ctrlRef.current = null; // nothing is left to stop
              setMetrics(evt.metrics);
              setSpent(evt.spent ?? null);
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
              wait = comesBackIn(evt, waited);
              if (wait !== null) break;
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
        return wait;
      };

      try {
        let req = asked instanceof Promise ? await asked : asked;
        for (let waited = 0; !ctrl.signal.aborted;) {
          let wait: number | null;
          try {
            wait = await ask(req, waited);
          } catch (e) {
            if (!(e instanceof ApiError)) throw e;
            const other = otherwise?.(e);
            if (other) {
              req = other;
              continue;
            }
            wait = comesBackIn(e, waited);
            if (wait === null) throw e;
          }
          if (wait === null || ctrl.signal.aborted) return;
          waited++;
          // What was found is there. Of the answer the server only said that it has to wait.
          setSteps((soFar) => soFar && { ...soFar, prompt: undefined, answer: undefined });
          setAsksAgainAt(Date.now() + wait * 1000);
          await pause(wait, ctrl.signal);
          if (!ctrl.signal.aborted) setAsksAgainAt(null);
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
    spent,
    errorMessage,
    cutShort,
    cutOff,
    asksAgainAt,
    waitsFor,
    start,
    cancel,
    reset,
    restore,
  };
}
