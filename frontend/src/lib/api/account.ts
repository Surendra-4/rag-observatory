import { apiFetch } from "./client";
import { ApiError } from "./errors";
import { clearToken, getToken } from "@/lib/auth/token";
import type { TokenResponse } from "./types";

/** Ends every session of this account, the caller's own included. */
export function endAllSessions(signal?: AbortSignal): Promise<{ message: string }> {
  return apiFetch("/api/v1/auth/sessions/end-all", { method: "POST", signal });
}

/**
 * Sets a new password and returns a fresh token for this device: the old one,
 * like every other session, stops working.
 */
export function changePassword(
  body: { current_password: string; new_password: string },
  signal?: AbortSignal
): Promise<TokenResponse> {
  return postWithPassword("/api/v1/auth/password", body, signal);
}

/** What shows that someone means to delete their account: its password or, if it has none, its email address. */
export type DeletionProof = { password: string } | { email: string };

/** Deletes the account, its private files and everything else the server keeps for it. */
export function deleteAccount(body: DeletionProof, signal?: AbortSignal): Promise<{ message: string }> {
  return postWithPassword("/api/v1/auth/delete", body, signal);
}

/**
 * A wrong password is refused with 401 too, which says nothing about the
 * session, so the token is dropped only when the server says the session
 * itself is over ("unauthorized").
 */
async function postWithPassword<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const sent = getToken();
  try {
    const res = await apiFetch<Response>(path, { method: "POST", body, signal, rawResponse: true });
    return (await res.json()) as T;
  } catch (e) {
    // Only the token this request carried: another tab may have stored a newer one meanwhile.
    if (e instanceof ApiError && e.status === 401 && e.code === "unauthorized" && getToken() === sent) clearToken();
    throw e;
  }
}
