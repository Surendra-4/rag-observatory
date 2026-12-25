"use client";

import * as React from "react";
import { statusApi, type StatusResponse } from "@/lib/api";
import { asError } from "@/lib/utils/asError";

/**
 * What the server says of itself, asked for again whenever `when` changes. `status` is its last answer, which stays
 * while the next one is on its way. `error` is why the latest did not come: whoever leaves something out for want of an
 * answer has to say so.
 */
export function useStatus(when?: unknown): { status: StatusResponse | null; error: Error | null; retry: () => void } {
  const [status, setStatus] = React.useState<StatusResponse | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [tries, setTries] = React.useState(0);
  React.useEffect(() => {
    let over = false;
    statusApi.getStatus().then(
      (answer) => {
        if (over) return;
        setStatus(answer);
        setError(null);
      },
      (e) => { if (!over) setError(asError(e)); },
    );
    return () => { over = true; };
  }, [when, tries]);
  const retry = () => {
    setError(null);
    setTries((n) => n + 1);
  };
  return { status, error, retry };
}
