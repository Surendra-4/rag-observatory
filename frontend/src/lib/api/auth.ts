import { apiFetch, resolveBaseUrl } from "./client";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import type { AuthProvidersInfo, AuthUser, CodeSent, TokenResponse, UserStats } from "./types";

interface MeResponseShape {
  user: AuthUser;
  request_id: string;
}

export async function getProviders(signal?: AbortSignal): Promise<AuthProvidersInfo> {
  const says = await apiFetch<AuthProvidersInfo>("/api/v1/auth/providers", { signal });
  noteWhatTheServerSays(says); // which rooms there are
  return says;
}

/** A new account's session or, where addresses are confirmed, what the code sent to this one is for. */
export function signup(body: { email: string; password: string; name?: string }): Promise<TokenResponse | CodeSent> {
  return apiFetch("/api/v1/auth/signup", { method: "POST", body });
}

export function confirmSignup(body: { signup_id: string; code: string }): Promise<TokenResponse> {
  return apiFetch("/api/v1/auth/signup/confirm", { method: "POST", body });
}

export function login(body: { email: string; password: string }): Promise<TokenResponse> {
  return apiFetch("/api/v1/auth/login", { method: "POST", body });
}

export function me(): Promise<MeResponseShape> {
  return apiFetch("/api/v1/auth/me");
}

export function resetRequest(email: string): Promise<{ message: string }> {
  return apiFetch("/api/v1/auth/reset/request", { method: "POST", body: { email } });
}

export function resetConfirm(token: string, password: string): Promise<TokenResponse> {
  return apiFetch("/api/v1/auth/reset/confirm", { method: "POST", body: { token, password } });
}

export function getMyStats(): Promise<{ stats: UserStats; request_id: string }> {
  return apiFetch("/api/v1/auth/me/stats");
}

export function resetMyStats(): Promise<{ stats: UserStats; request_id: string }> {
  return apiFetch("/api/v1/auth/me/stats/reset", { method: "POST" });
}

/** Full URL to kick off an OAuth provider (used as an <a href> — a real
 * top-level navigation, so the provider redirect + state cookie work).
 * `tab` comes back with the answer: see @/lib/auth/oauthTab. */
export function oauthStartUrl(provider: "google" | "github", tab: string): string {
  return `${resolveBaseUrl()}/api/v1/auth/${provider}?tab=${encodeURIComponent(tab)}`;
}
