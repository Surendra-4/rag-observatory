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
 *
 * A wrong current password is refused with 401 as well, which says nothing
 * about the session, so the token is dropped only when the server says the
 * session itself is over ("unauthorized").
 */
export async function changePassword(
  body: { current_password: string; new_password: string },
  signal?: AbortSignal
): Promise<TokenResponse> {
  const sent = getToken();
  try {
    const res = await apiFetch<Response>("/api/v1/auth/password", { method: "POST", body, signal, rawResponse: true });
    return (await res.json()) as TokenResponse;
  } catch (e) {
    // Only the token this request carried: another tab may have stored a newer one meanwhile.
    if (e instanceof ApiError && e.status === 401 && e.code === "unauthorized" && getToken() === sent) clearToken();
    throw e;
  }
}
