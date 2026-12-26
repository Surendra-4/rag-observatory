"use client";

import * as React from "react";
import { useArrival } from "../useArrival";

/** Unfolds what holds the place in the address, and brings the reader there. A link that the router follows does not do so by itself. */
export function OpenOnArrival() {
  const { arrival } = useArrival();
  React.useLayoutEffect(() => {
    const place = arrival.id ? document.getElementById(arrival.id) : null;
    const folded = place?.closest<HTMLDetailsElement>("details:not([open])");
    if (!place || !folded) return;
    folded.open = true;
    if (!arrival.goThere) return;
    place.scrollIntoView();
    place.focus({ preventScroll: true });
  }, [arrival]);
  return null;
}
