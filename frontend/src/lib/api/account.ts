import { apiFetch, bodyOf } from "./client";
import { ApiError } from "./errors";
import { clearToken, getToken } from "@/lib/auth/token";
import type { TokenResponse } from "./types";

/** Ends every session of this account, the caller's own included. */
export function endAllSessions(): Promise<{ message: string }> {
  return apiFetch("/api/v1/auth/sessions/end-all", { method: "POST" });
}

/**
 * Sets a new password and returns a fresh token for this device: the old one,
 * like every other session, stops working.
 */
export function changePassword(
  body: { current_password: string; new_password: string }
): Promise<TokenResponse> {
  return postWithPassword("/api/v1/auth/password", body);
}

/** What shows that someone means to delete their account: its password or, if it has none, its email address. */
export type DeletionProof = { password: string } | { email: string };

/** Deletes the account, its private files and everything else the server keeps for it. `not_cleaned`: how many places on the server may still hold some of their text. */
export function deleteAccount(body: DeletionProof): Promise<{ message: string; not_cleaned?: number }> {
  return postWithPassword("/api/v1/auth/delete", body);
}

/** Whether this account's use of the site is counted: its own choice, also on a server that counts nothing. */
export function getUsage(): Promise<{ counted: boolean }> {
  return apiFetch("/api/v1/account/usage");
}

/** Turned off, the server also deletes what it had counted for the account. */
export function setUsage(counted: boolean): Promise<{ counted: boolean }> {
  return apiFetch("/api/v1/account/usage", { method: "PUT", body: { counted } });
}

/**
 * A wrong password is refused with 401 too, which says nothing about the
 * session, so the token is dropped only when the server says the session
 * itself is over ("unauthorized").
 */
async function postWithPassword<T>(path: string, body: unknown): Promise<T> {
  const sent = getToken();
  try {
    return await bodyOf<T>(await apiFetch<Response>(path, { method: "POST", body, rawResponse: true }));
  } catch (e) {
    // Only the token this request carried: another tab may have stored a newer one meanwhile.
    if (e instanceof ApiError && e.status === 401 && e.code === "unauthorized" && getToken() === sent) clearToken();
    throw e;
  }
}
