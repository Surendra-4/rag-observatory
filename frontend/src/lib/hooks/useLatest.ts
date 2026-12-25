"use client";

import * as React from "react";
import { asError } from "@/lib/utils/asError";

interface Latest<T> {
  /** The answer to what is asked now. */
  answer: T | null;
  /** The last answer that came: to an earlier request while the newest is on its way, or after that one failed. */
  last: T | null;
  loading: boolean;
  error: Error | null;
  retry: () => void;
}

/**
 * The answer to whatever is asked now. `key` stands for everything `ask` sends; null asks
 * nothing. Another key cancels the request before it, whose answer is dropped however late
 * it comes in. A request goes out once its key has stayed the same for `waitMs`.
 */
export function useLatest<T>(request: { key: string; ask: (signal: AbortSignal) => Promise<T> } | null, waitMs = 0): Latest<T> {
  const [came, setCame] = React.useState<{ key: string; value: T } | null>(null);
  /** The request that is over, one way or the other. */
  const [over, setOver] = React.useState<{ key: string; error: Error | null } | null>(null);
  const key = request?.key ?? null;
  const settled = over !== null && over.key === key;

  React.useEffect(() => {
    if (!request || settled) return;
    const { key, ask } = request;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      ask(controller.signal).then(
        (value) => {
          if (controller.signal.aborted) return;
          setCame({ key, value });
          setOver({ key, error: null });
        },
        (e) => {
          if (!controller.signal.aborted) setOver({ key, error: asError(e) });
        },
      );
    }, waitMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, settled, waitMs]);

  const retry = React.useCallback(() => setOver(null), []);
  return {
    answer: came !== null && came.key === key ? came.value : null,
    last: came?.value ?? null,
    loading: key !== null && !settled,
    error: settled ? over.error : null,
    retry,
  };
}
