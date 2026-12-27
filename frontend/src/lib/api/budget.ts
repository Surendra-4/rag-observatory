import { apiFetch } from "./client";

export interface Left {
  left: number;
  of: number;
  /** Unix time. */
  resets_at: number | null;
}

/** What is left today. Null wherever there is no limit, as on one's own computer. */
export interface Budget {
  /** Calls to the chat model, for everyone together. */
  calls: Left | null;
  /** This account's part of them. */
  yours: { questions: Left | null; measuring: Left | null } | null;
  /** Passages that can be made, for everyone together. */
  passages: Left | null;
  /** Why there is no call to the chat model to be had from where this request comes. Left out otherwise. */
  why?: string;
  request_id: string;
}

/** Only on a server with pipelines, and with an account. */
export function getBudget(signal?: AbortSignal): Promise<Budget> {
  return apiFetch("/api/v1/budget", { signal });
}
