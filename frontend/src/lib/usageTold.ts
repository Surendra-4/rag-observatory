import * as React from "react";

/**
 * Browser storage, one for each account: that its owner was told something, so that the note that told them does not come
 * back. `prefix` is the start of the key, which the account's id follows.
 */
export function toldUnder(prefix: string) {
  const toldKey = (account: string) => `${prefix}${account}`;
  /** Who was told where the browser stores nothing: it lasts as long as the page, then. */
  const unstored = new Set<string>();
  const listeners = new Set<() => void>();

  const wasTold = (account: string): boolean => {
    try {
      return unstored.has(account) || window.localStorage.getItem(toldKey(account)) !== null;
    } catch {
      return false;
    }
  };

  const subscribe = (changed: () => void) => {
    listeners.add(changed);
    window.addEventListener("storage", changed); // another tab
    return () => {
      listeners.delete(changed);
      window.removeEventListener("storage", changed);
    };
  };

  return {
    setTold(account: string): void {
      try {
        window.localStorage.setItem(toldKey(account), "yes");
      } catch {
        unstored.add(account);
      }
      listeners.forEach((changed) => changed());
    },

    /** For an account that was deleted. */
    forgetTold(account: string): void {
      unstored.delete(account);
      try {
        window.localStorage.removeItem(toldKey(account));
      } catch {
        // Then nothing was stored either.
      }
    },

    /** Whether the owner of the account was told, in this browser. */
    useTold: (account: string): boolean => React.useSyncExternalStore(subscribe, () => wasTold(account), () => true),
  };
}

/** That the site counts how it is used. */
export const { setTold, forgetTold, useTold } = toldUnder("rag_usage_told_");
