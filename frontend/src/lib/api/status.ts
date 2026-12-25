import { apiFetch } from "./client";
import type { StatusResponse } from "./types";

/** `preview`: a preview build, which keeps its own accounts and files. */
export function getHealth(signal?: AbortSignal): Promise<{ status: string; uptime_s: number; version: string; preview?: boolean }> {
  return apiFetch("/health", { signal });
}

export function getStatus(signal?: AbortSignal): Promise<StatusResponse> {
  return apiFetch("/api/v1/status", { signal });
}
