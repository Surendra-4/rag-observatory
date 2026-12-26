import * as React from "react";

/*
 * Whether the server has pipelines (RAG_PIPELINES__ENABLED), and with them the rooms Build and Evaluate. It says so in the
 * answer to `getProviders`, which every page asks for anyway to know whether it counts (lib/usage.ts), so nothing is asked
 * for this alone. Kept in memory, not in the browser. A site that was built together with such a server knows it before
 * (next.config.ts), and the server's own answer counts all the same.
 */

const AS_BUILT = process.env.PIPELINES_AS_BUILT === "yes" ? true : null;
let pipelines: boolean | null = AS_BUILT;
const listeners = new Set<() => void>();

/** Called with each answer. A server that does not say so has none. */
export function noteWhatTheServerSays(says: { pipelines?: boolean }): void {
  const now = says.pipelines === true;
  if (now === pipelines) return;
  pipelines = now;
  listeners.forEach((changed) => changed());
}

/** Null until it is known. */
export const hasPipelines = (): boolean | null => pipelines;

function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

export const useHasPipelines = (): boolean | null => React.useSyncExternalStore(subscribe, hasPipelines, () => AS_BUILT);
