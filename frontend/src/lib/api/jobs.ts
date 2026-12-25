import { apiFetch } from "./client";

/** Work the server does in the background. Only an admin may see it. */
export interface Job {
  id: string;
  /** "index_build", "index_benchmark", and others for work people start for themselves. */
  type: string;
  /** What it does, in words: "Build index small". */
  label: string;
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  /** From 0 to 100. */
  progress: number;
  /** What it is doing now, in the server's words. */
  message: string;
  /** Null until it has succeeded. Always null, as `error` is, for work someone started for themselves. */
  result: Record<string, unknown> | null;
  error: string | null;
  /** In seconds since 1970, as the two after it. */
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  cancel_requested: boolean;
}

/** The newest first, up to 50 unless told otherwise. The server keeps them in memory: after a restart there are none. */
export function listJobs(
  { type, limit }: { type?: string; limit?: number } = {},
  signal?: AbortSignal
): Promise<{ jobs: Job[]; request_id: string }> {
  const query = new URLSearchParams();
  if (type) query.set("type", type);
  if (limit) query.set("limit", String(limit));
  return apiFetch(`/api/v1/jobs?${query}`, { signal });
}

export function getJob(id: string, signal?: AbortSignal): Promise<{ job: Job; request_id: string }> {
  return apiFetch(`/api/v1/jobs/${encodeURIComponent(id)}`, { signal });
}
