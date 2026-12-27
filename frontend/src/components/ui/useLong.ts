"use client";

import * as React from "react";

/** From here on a wait is no longer an ordinary one, on a slow line either. */
const LONG_MS = 15_000;

/** What is said then. */
export const TAKES_LONG = "This takes longer than usual. If nothing comes, load the page again.";

/** Whether what is waited for has taken long by now. `what` is the thing itself: with another one the wait begins anew. */
export function useLong(what: string): boolean {
  const [over, setOver] = React.useState<string | null>(null);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setOver(what), LONG_MS);
    return () => window.clearTimeout(timer);
  }, [what]);
  return over === what;
}
