"use client";

import * as React from "react";

/**
 * Which tab is open: the one the address asks for, as /settings?tab=status does, or else the first. Opening another
 * puts it in the address, so that a reload and the way back from another page find it open.
 * Null until the page is in place, because until then the address is still that of the page before.
 */
export function useTabInAddress(tabs: ReadonlyArray<{ id: string }>): [active: string | null, open: (id: string) => void] {
  const [active, setActive] = React.useState<string | null>(null);
  React.useLayoutEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    setActive((tabs.find((t) => t.id === wanted) ?? tabs[0]).id);
  }, [tabs]);
  const open = (id: string) => {
    setActive(id);
    window.history.replaceState(null, "", `?tab=${id}`);
  };
  return [active, open];
}
