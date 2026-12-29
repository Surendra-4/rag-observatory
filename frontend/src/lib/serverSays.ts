import * as React from "react";

/*
 * What the server says of itself in its answer to `getProviders`, which every counted page asks for anyway (lib/usage.ts):
 * whether it has pipelines (RAG_PIPELINES__ENABLED), and with them the rooms Build and Evaluate, and whether it mails new
 * findings. Kept in memory, not in the browser. A site that was built together with a server with pipelines knows that before
 * (next.config.ts), and the server's own answer counts all the same.
 */

const AS_BUILT = process.env.PIPELINES_AS_BUILT === "yes" ? true : null;
let pipelines: boolean | null = AS_BUILT;
let newsletter: boolean | null = null;
const listeners = new Set<() => void>();

/** Called with each answer. A server that does not say so has neither. */
export function noteWhatTheServerSays(says: { pipelines?: boolean; newsletter?: boolean }): void {
  const [rooms, mails] = [says.pipelines === true, says.newsletter === true];
  if (rooms === pipelines && mails === newsletter) return;
  [pipelines, newsletter] = [rooms, mails];
  listeners.forEach((changed) => changed());
}

/** Null until it is known. */
export const hasPipelines = (): boolean | null => pipelines;
export const hasNewsletter = (): boolean | null => newsletter;

function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

export const useHasPipelines = (): boolean | null => React.useSyncExternalStore(subscribe, hasPipelines, () => AS_BUILT);
export const useHasNewsletter = (): boolean | null => React.useSyncExternalStore(subscribe, hasNewsletter, () => null);
