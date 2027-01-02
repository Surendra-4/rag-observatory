"use client";

import * as React from "react";

/** Long enough for a screen reader to have taken in a region that has just appeared. */
const LATER_MS = 150;

/**
 * A live region that appears with its words already in it is often not spoken: screen readers tell of what changes in one.
 * Give the number as the `key` of what holds the words. A moment after they appear they are written once more, in a region
 * that is there by then.
 */
export function useWrittenAgain(): number {
  const [times, setTimes] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setTimes(1), LATER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return times;
}
