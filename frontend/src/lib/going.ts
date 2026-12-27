import * as React from "react";

/*
 * Whether another page of the site is on its way. Next.js leaves the page that is there until the next one has come, which on a
 * slow line takes seconds, and says nothing meanwhile. It does say when it sets out (src/instrumentation-client.ts).
 */

let to: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null): void {
  if (next === to) return;
  to = next;
  listeners.forEach((changed) => changed());
}

/** Somebody pressed a link, or Back. Another place on the same page is no other page, and nor is the way back to it. */
export function begins(address: string): void {
  const { pathname } = new URL(address, window.location.href);
  set(pathname === window.location.pathname ? null : pathname);
}

export const arrived = (): void => set(null);

function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

/** Not a state of React's: one that is set while a page is on its way would wait for that page too. */
export const useGoing = (): boolean => React.useSyncExternalStore(subscribe, () => to !== null, () => false);
