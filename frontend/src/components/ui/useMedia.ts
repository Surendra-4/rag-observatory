"use client";

import * as React from "react";

/** Whether the window is as `query` says, and again when that changes. The server cannot know, so what it sends is for "no". */
export function useMedia(query: string): boolean {
  const watch = React.useCallback((changed: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, [query]);
  return React.useSyncExternalStore(watch, () => window.matchMedia(query).matches, () => false);
}
