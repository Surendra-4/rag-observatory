/**
 * JWT access-token storage. Persisted in localStorage so a refresh keeps the
 * session; a tiny in-memory mirror avoids a localStorage read on every request.
 * A subscriber list lets the API client clear the token on a 401, and tabs
 * tell each other when one of them signs in or out.
 */

import { noteSignIn } from "@/lib/auth/beenHere";
import { forgetOldNames, OLD_SIGN_IN } from "@/lib/carryOver";

const KEY = "rag_access_token";

let cached: string | null | undefined; // undefined = not yet read

/** `before` is the token that was in use until this change, if any. */
type TokenListener = (token: string | null, fromAnotherTab: boolean, before: string | null) => void;
const listeners = new Set<TokenListener>();

// Keep tabs in step. Without this a second tab goes on sending the token it
// read at start: after a password change in the first tab that one is refused,
// and the refusal would delete the new token for both.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return; // null: the whole storage was cleared
    const before = cached === undefined ? e.oldValue ?? null : cached;
    const token = e.key === null ? null : e.newValue;
    cached = token;
    if (token !== before) listeners.forEach((fn) => fn(token, true, before));
  });
}

export function getToken(): string | null {
  if (cached !== undefined) return cached;
  try {
    cached = window.localStorage.getItem(KEY);
  } catch {
    cached = null;
  }
  return cached;
}

export function setToken(token: string | null): void {
  const before = getToken();
  cached = token;
  // Signing in, out, or a sign-in that ran out: someone has an account here.
  if (token || before) noteSignIn();
  try {
    if (token) window.localStorage.setItem(KEY, token);
    else {
      window.localStorage.removeItem(KEY);
      // So that the next page does not sign the person in again. A tab from before in which someone else signed in keeps what is theirs.
      const old = window.localStorage.getItem(OLD_SIGN_IN);
      if (!old || tokenAccount(old) === tokenAccount(before)) forgetOldNames();
    }
  } catch {
    // private mode / SSR — in-memory mirror still works for the session.
  }
  listeners.forEach((fn) => fn(token, false, before));
}

export function clearToken(): void {
  setToken(null);
}

/**
 * Drop the token after the server refused it, but only if it is still the one
 * that request carried: an answer to a request sent just before a password
 * change must not sign out the session that replaced it.
 */
export function dropRefusedToken(sentAuthorization: string | undefined): void {
  if (sentAuthorization === `Bearer ${getToken()}`) clearToken();
}

export function onTokenChange(fn: TokenListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** What a token says about itself. Not checked: only the server can check a signature. */
function claims(token: string | null): { sub?: unknown; exp?: unknown } | null {
  try {
    const body = token?.split(".")[1];
    const said = body ? JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/"))) : null;
    return said && typeof said === "object" ? said : null;
  } catch {
    return null;
  }
}

/** The account a token was issued to, or null when it cannot be read. */
export function tokenAccount(token: string | null): string | null {
  const sub = claims(token)?.sub;
  return typeof sub === "string" ? sub : null;
}

/** Calls `fn` when nothing that belongs to the account of before may stay: at a sign-out, and when someone else signs in. Not when the same account's sign-in is renewed. */
export const onAccountChange = (fn: () => void): (() => void) =>
  onTokenChange((token, _fromAnotherTab, before) => {
    const account = tokenAccount(token);
    if (account === null || account !== tokenAccount(before)) fn();
  });

/** Whether a token has simply run out, as opposed to being ended on purpose. */
export function tokenRanOut(token: string | null, now: number = Date.now()): boolean {
  const exp = claims(token)?.exp;
  return typeof exp === "number" && exp * 1000 <= now;
}
