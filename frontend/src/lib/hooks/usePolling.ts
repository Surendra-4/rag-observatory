"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";

interface PollingResult<T> {
  data: T | null;
  error: ApiError | null;
}

const NOTHING = { data: null, error: null };

/**
 * Periodically re-runs `fetcher` at `intervalMs`.
 *
 * `key` is what the request depends on, such as how many rows are asked for. When
 * it changes, `fetcher` runs at once, and nothing of the request before is returned.
 *
 * Behavior:
 *   - immediate fetch on mount
 *   - subsequent fetches every `intervalMs` ms
 *   - skips while `document.visibilityState === "hidden"` (saves backend load)
 *   - aborts in-flight on unmount or interval restart
 *   - surfaces every failure as an ApiError
 */
export function usePolling<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  intervalMs: number,
  enabled = true,
  key?: string | number
): PollingResult<T> {
  const [got, setGot] = useState<PollingResult<T> & { key?: string | number }>({ ...NOTHING, key });
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let ctrl = new AbortController();

    const runOnce = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      ctrl = new AbortController();
      try {
        const data = await fetcherRef.current(ctrl.signal);
        if (!cancelled) setGot({ data, error: null, key });
      } catch (e) {
        if (cancelled) return;
        const error = e instanceof ApiError ? e : new ApiError({ status: 0, code: "unknown", message: String(e) });
        setGot((was) => ({ ...(was.key === key ? was : NOTHING), error, key }));
      }
    };

    runOnce();
    const timer = setInterval(runOnce, intervalMs);
    return () => {
      cancelled = true;
      ctrl.abort();
      clearInterval(timer);
    };
  }, [intervalMs, enabled, key]);

  const { data, error } = got.key === key ? got : NOTHING;
  return { data, error };
}
