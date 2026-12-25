import { apiFetch } from "./client";
import type { MetricsSnapshot, RecentTracesResponse, UsageReport } from "./types";

/** How the site was used in the latest 7, 30 or 90 days. For the admin only. */
export function getUsageReport(days: 7 | 30 | 90, signal?: AbortSignal): Promise<UsageReport> {
  return apiFetch(`/api/v1/dashboard/usage?days=${days}`, { signal });
}

export function getMetricsSnapshot(signal?: AbortSignal): Promise<MetricsSnapshot> {
  return apiFetch("/api/v1/metrics/snapshot", { signal });
}

export function getRecentTraces(
  limit = 20,
  signal?: AbortSignal
): Promise<RecentTracesResponse> {
  return apiFetch(`/api/v1/traces/recent?limit=${limit}`, { signal });
}
