import { apiFetch } from "./client";
import { ApiError } from "./errors";
import type {
  IngestionResponse,
  IngestTextRequest,
  UploadCancelledResponse,
  UploadCreatedResponse,
  UploadPartResponse,
} from "./types";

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

// ---- One large file, sent in parts ----------------------------------- //
// The host refuses a request body over a few megabytes, so a bigger file is
// announced, sent a part at a time, then put together on the server.

const UPLOADS = "/api/v1/ingest/uploads";

export function createUpload(
  filename: string,
  size: number,
  signal?: AbortSignal
): Promise<UploadCreatedResponse> {
  return apiFetch(UPLOADS, { method: "POST", body: { filename, size }, signal });
}

/** Sending a part again replaces it. */
export function sendUploadPart(
  uploadId: string,
  n: number,
  data: Blob,
  signal?: AbortSignal
): Promise<UploadPartResponse> {
  return apiFetch(`${UPLOADS}/${encodeURIComponent(uploadId)}/parts/${n}`, {
    method: "PUT",
    body: data,
    contentType: "application/octet-stream",
    signal,
  });
}

export function finishUpload(
  uploadId: string,
  reset: boolean,
  share = false,
  signal?: AbortSignal
): Promise<IngestionResponse> {
  return apiFetch(`${UPLOADS}/${encodeURIComponent(uploadId)}/finish`, {
    method: "POST",
    body: { reset, share },
    signal,
  });
}

export function cancelUpload(
  uploadId: string,
  signal?: AbortSignal
): Promise<UploadCancelledResponse> {
  return apiFetch(`${UPLOADS}/${encodeURIComponent(uploadId)}`, { method: "DELETE", signal });
}

export interface UploadInPartsOptions {
  reset?: boolean;
  share?: boolean;
  /** Called with (0, total) once the server says how many parts, then after each part. */
  onProgress?: (sentParts: number, totalParts: number) => void;
  signal?: AbortSignal;
}

/**
 * When the server is busy adding other files it answers 503 and keeps the
 * upload, so finishing is asked for again a few times before giving up: the
 * parts are already there, and sending them all again would be a waste.
 */
export const FINISH_TRIES = 3;
export const FINISH_WAIT_MS = 4000;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

async function finishWhenFree(uploadId: string, reset: boolean, share: boolean, signal?: AbortSignal): Promise<IngestionResponse> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await finishUpload(uploadId, reset, share, signal);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 503 || attempt >= FINISH_TRIES) throw e;
      await pause(FINISH_WAIT_MS, signal);
    }
  }
}

/** Send one file in parts and add it, as `ingestFiles` would for a small one. */
export async function uploadInParts(
  file: File,
  { reset = false, share = false, onProgress, signal }: UploadInPartsOptions = {}
): Promise<IngestionResponse> {
  const { upload_id, part_size, parts } = await createUpload(file.name, file.size, signal);
  try {
    onProgress?.(0, parts);
    for (let n = 0; n < parts; n++) {
      const start = n * part_size;
      await sendUploadPart(upload_id, n, file.slice(start, start + part_size), signal);
      onProgress?.(n + 1, parts);
    }
    return await finishWhenFree(upload_id, reset, share, signal);
  } catch (e) {
    // Otherwise the parts sit on the server, counting against what this person
    // may have waiting, until they are swept away an hour later. No signal:
    // this must still go out when the caller aborted.
    await cancelUpload(upload_id).catch(() => {});
    throw e;
  }
}
