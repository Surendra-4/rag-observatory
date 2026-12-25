import { apiFetch } from "./client";
import type { CacheStatsResponse } from "./types";

export function getCacheStats(): Promise<CacheStatsResponse> {
  return apiFetch("/api/v1/cache/stats");
}

export function clearCache(): Promise<{ cleared: boolean; request_id: string }> {
  return apiFetch("/api/v1/cache/clear", { method: "POST" });
}
