import { apiFetch } from "./client";
import type { RuntimeConfigResponse } from "./types";

export function getRuntimeConfig(): Promise<RuntimeConfigResponse> {
  return apiFetch("/api/v1/config/runtime");
}

/** Patch live-query settings (applied to the running pipeline immediately). */
export function patchLive(
  patch: Record<string, unknown>
): Promise<{ live: Record<string, unknown>; request_id: string }> {
  return apiFetch("/api/v1/config/runtime/live", { method: "PATCH", body: patch });
}
