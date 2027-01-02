/**
 * Whether anyone has signed in on this browser. Whoever has not is led to make an account, not to sign in to one they
 * never had. It says nothing of who, and stays after signing out. The Privacy page lists it.
 */

const KEY = "rag_signed_in_here";

/** What an account left behind here before this was kept, which says the same. */
const LEFT_BEHIND = /^rag_(usage_told_|admin_told_|lab_guide_|uploads_seen:|conversations_)/;

export function noteSignIn(): void {
  try {
    window.localStorage.setItem(KEY, "yes");
  } catch {
    // This browser stores nothing: the next page that needs an account offers to make one, with the way to sign in on it.
  }
}

/** For an account that was deleted. */
export function forgetSignIn(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Then nothing was stored either.
  }
}

export function signedInHereBefore(): boolean {
  try {
    const store = window.localStorage;
    return store.getItem(KEY) !== null || Array.from({ length: store.length }, (_, i) => store.key(i) ?? "").some((name) => LEFT_BEHIND.test(name));
  } catch {
    return false;
  }
}
