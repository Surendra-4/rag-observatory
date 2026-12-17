import { consumeSse } from "./sseProgress";

/** Stream a job's progress (`progress` / `done` events) until it ends. */
export function streamJob(
  jobId: string,
  onEvent: (event: string, data: Record<string, unknown>) => void,
  signal?: AbortSignal
): Promise<void> {
  return consumeSse(`/api/v1/jobs/${encodeURIComponent(jobId)}/stream`, onEvent, { signal });
}
