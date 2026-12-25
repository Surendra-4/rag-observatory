/**
 * A sign-up whose address still has to be confirmed with the code sent to it.
 *
 * Kept for this tab only: phones reload a page while its reader is off in
 * their mail, and the code works only with the id this browser was given.
 * Never the password.
 */
export interface WaitingSignup {
  id: string;
  email: string;
  /** When the code stops working, in milliseconds. */
  until: number;
}

const KEY = "rag_waiting_signup";

export function readWaitingSignup(): WaitingSignup | null {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as Partial<WaitingSignup> | null;
    if (typeof kept?.id === "string" && typeof kept.email === "string" && typeof kept.until === "number" && kept.until > Date.now()) {
      return { id: kept.id, email: kept.email, until: kept.until };
    }
  } catch { /* storage blocked, or not ours */ }
  keepWaitingSignup(null);
  return null;
}

export function keepWaitingSignup(waiting: WaitingSignup | null): void {
  try {
    if (waiting) window.sessionStorage.setItem(KEY, JSON.stringify(waiting));
    else window.sessionStorage.removeItem(KEY);
  } catch { /* storage blocked: it lasts until the page is reloaded */ }
}
