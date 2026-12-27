import { AFTER_SIGN_IN, safeNext } from "@/lib/utils/paths";

/**
 * Ties the answer to a sign-in with Google or GitHub to the tab that asked for it. The answer is an address with a
 * token in it, and anyone can write such an address: a token from someone else's link would sign its reader in to
 * someone else's account. So the tab makes up a value and keeps it to itself. The server hands it back beside the
 * token (see oauth_start in src/api/routes/auth.py), and only then is the token taken.
 */
const KEY = "rag_oauth_tab";
/** Where the tab was on its way to. It stays here: the address of the answer cannot say where that leads. */
const NEXT = "rag_oauth_next";

/** This tab goes off to sign in, on its way to `next`. Returns the value that the answer has to bring back. */
export function beginOAuth(next: string | null = null): string {
  const tab = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  try {
    window.sessionStorage.setItem(KEY, tab);
    const wanted = safeNext(next);
    // What an earlier sign-in wanted does not count for this one.
    if (wanted === AFTER_SIGN_IN) window.sessionStorage.removeItem(NEXT);
    else window.sessionStorage.setItem(NEXT, wanted);
  } catch { /* storage blocked: the cookie of this sign-in is too, and the server turns it down */ }
  return tab;
}

/** Whether `tab` answers the sign-in this tab began last. Right or wrong, that one is over then: it has one answer. */
export function answersOAuth(tab: string | null): boolean {
  try {
    const begun = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return begun !== null && begun === tab;
  } catch {
    return false;
  }
}

/** Where that sign-in was to lead. Like its value this is read once, and it goes through `safeNext` again: what a browser kept is not taken on trust. */
export function wantedByOAuth(): string {
  try {
    const next = window.sessionStorage.getItem(NEXT);
    window.sessionStorage.removeItem(NEXT);
    return safeNext(next);
  } catch {
    return AFTER_SIGN_IN;
  }
}
