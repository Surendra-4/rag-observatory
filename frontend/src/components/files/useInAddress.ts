"use client";

import * as React from "react";

/**
 * Choices kept in the address, as in /files?type=PDF&view=details, so that a reload and the way back from another page
 * find them as they were left. One that is as at the `start` is left out of it. Null until the page is in place,
 * because until then the address is still that of the page before.
 */
export function useInAddress<K extends string>(start: Readonly<Record<K, string>>): [chosen: Record<K, string> | null, choose: (change: Partial<Record<K, string>>) => void] {
  const [chosen, setChosen] = React.useState<Record<K, string> | null>(null);
  React.useLayoutEffect(() => {
    const address = new URLSearchParams(window.location.search);
    const found: Record<K, string> = { ...start };
    for (const name in start) found[name] = address.get(name) ?? start[name];
    setChosen(found);
  }, [start]);

  const choose = (change: Partial<Record<K, string>>) => {
    const next: Record<K, string> = { ...(chosen ?? start), ...change };
    const address = new URLSearchParams(window.location.search);
    for (const name in start) {
      if (next[name] === start[name]) address.delete(name);
      else address.set(name, next[name]);
    }
    setChosen(next);
    const query = address.toString();
    window.history.replaceState(null, "", window.location.pathname + (query && `?${query}`));
  };
  return [chosen, choose];
}
