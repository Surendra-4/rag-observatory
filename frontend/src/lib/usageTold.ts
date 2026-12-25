import * as React from "react";

/** Browser storage, one for each account: that its owner was told that the site counts how it is used. */
const toldKey = (account: string) => `rag_usage_told_${account}`;

/** Who was told where the browser stores nothing: it lasts as long as the page, then. */
const unstored = new Set<string>();
const listeners = new Set<() => void>();

function wasTold(account: string): boolean {
  try {
    return unstored.has(account) || window.localStorage.getItem(toldKey(account)) !== null;
  } catch {
    return false;
  }
}

export function setTold(account: string): void {
  try {
    window.localStorage.setItem(toldKey(account), "yes");
  } catch {
    unstored.add(account);
  }
  listeners.forEach((changed) => changed());
}

/** For an account that was deleted. */
export function forgetTold(account: string): void {
  unstored.delete(account);
  try {
    window.localStorage.removeItem(toldKey(account));
  } catch {
    // Then nothing was stored either.
  }
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  window.addEventListener("storage", changed); // another tab
  return () => {
    listeners.delete(changed);
    window.removeEventListener("storage", changed);
  };
}

/** Whether the owner of the account was told, in this browser. */
export const useTold = (account: string): boolean => React.useSyncExternalStore(subscribe, () => wasTold(account), () => true);
