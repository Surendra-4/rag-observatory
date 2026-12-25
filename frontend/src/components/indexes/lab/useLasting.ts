"use client";

import * as React from "react";

/** Work that is over sooner than this would only make the page flicker if it were shown. */
const LASTING_MS = 200;

/** True once `on` has been true for a moment: from then on, say how far the work is and offer to stop it. */
export function useLasting(on: boolean): boolean {
  const [lasting, setLasting] = React.useState(false);
  React.useEffect(() => {
    if (!on) return setLasting(false);
    const timer = window.setTimeout(() => setLasting(true), LASTING_MS);
    return () => window.clearTimeout(timer);
  }, [on]);
  return on && lasting;
}
