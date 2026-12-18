import { apiFetch } from "./client";
import type { IngestionResponse, IngestTextRequest } from "./types";

export function ingestText(
  body: IngestTextRequest,
  signal?: AbortSignal
): Promise<IngestionResponse> {
  return apiFetch("/api/v1/ingest/text", { method: "POST", body, signal });
}

export function ingestFiles(
  files: File[],
  reset: boolean,
  share = false,
  signal?: AbortSignal
): Promise<IngestionResponse> {
  const fd = new FormData();
  for (const f of files) fd.append("files", f, f.name);
  fd.append("reset", String(reset));
  fd.append("share", String(share));
  return apiFetch("/api/v1/ingest/files", {
    method: "POST",
    body: fd,
    formData: true,
    signal,
  });
}
