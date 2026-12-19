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

// ---- Adding files in the background ----------------------------------- //
// A server that runs jobs (not the hosted site) can answer at once with a job
// that adds the files, when asked to with `background`. The hosted site
// ignores the request and answers with the outcome, as always.

/** A job on the server adding files, as the person who started it sees it. */
export interface IngestJob {
  job_id: string;
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  /** What it is doing, in a few words: "Waiting to start", "Reading 3 files", "Done". */
  message: string;
  /** The files it adds, by name. */
  files: string[];
  /** Once it succeeded: what adding the files in the request would have answered. */
  result: IngestionResponse | null;
  /** Once it failed: why, in plain words. */
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

export interface IngestJobResponse {
  job: IngestJob;
  request_id: string;
}

/** What sending files answers: what was added or, when the server took the work over, the job adding them. */
export type SentFiles = IngestionResponse | IngestJobResponse;

export const isJob = (answer: SentFiles): answer is IngestJobResponse => "job" in answer;

export interface SendOptions {
  /** Ask the server to add them after answering, if it runs jobs. */
  background?: boolean;
  signal?: AbortSignal;
  /**
   * The sign-in token to send, asked for just before each request goes out,
   * so that none leaves for an account it was not meant for: throwing stops
   * it there. Without it, whoever is signed in now is sent.
   */
  as?: () => string;
}

/** Who a request goes out as: the token `as` gives, or (without it) whoever is signed in. */
const signedAs = (as?: () => string) => (as ? { Authorization: `Bearer ${as()}` } : undefined);

export function ingestFiles(
  files: File[],
  reset: boolean,
  share = false,
  { background = false, signal, as }: SendOptions = {}
): Promise<SentFiles> {
  const fd = new FormData();
  for (const f of files) fd.append("files", f, f.name);
  fd.append("reset", String(reset));
  fd.append("share", String(share));
  if (background) fd.append("background", "true");
  return apiFetch("/api/v1/ingest/files", {
    method: "POST",
    body: fd,
    formData: true,
    headers: signedAs(as),
    signal,
  });
}

export function getIngestJob(jobId: string, { signal, as }: SendOptions = {}): Promise<IngestJobResponse> {
  return apiFetch(`/api/v1/ingest/jobs/${encodeURIComponent(jobId)}`, { headers: signedAs(as), signal });
}

/** Your jobs adding files: those still running, and those finished in the last hour. */
export function listIngestJobs({ signal, as }: SendOptions = {}): Promise<{ jobs: IngestJob[]; request_id: string }> {
  return apiFetch("/api/v1/ingest/jobs", { headers: signedAs(as), signal });
}

// ---- One large file, sent in parts ----------------------------------- //
// The host refuses a request body over a few megabytes, so a bigger file is
// announced, sent a part at a time, then put together on the server.

const UPLOADS = "/api/v1/ingest/uploads";

export function createUpload(
  filename: string,
  size: number,
  { signal, as }: SendOptions = {}
): Promise<UploadCreatedResponse> {
  return apiFetch(UPLOADS, { method: "POST", body: { filename, size }, headers: signedAs(as), signal });
}

/** Sending a part again replaces it. */
export function sendUploadPart(
  uploadId: string,
  n: number,
  data: Blob,
  { signal, as }: SendOptions = {}
): Promise<UploadPartResponse> {
  return apiFetch(`${UPLOADS}/${encodeURIComponent(uploadId)}/parts/${n}`, {
    method: "PUT",
    body: data,
    contentType: "application/octet-stream",
    headers: signedAs(as),
    signal,
  });
}

export function finishUpload(
  uploadId: string,
  reset: boolean,
  share = false,
  { background = false, signal, as }: SendOptions = {}
): Promise<SentFiles> {
  return apiFetch(`${UPLOADS}/${encodeURIComponent(uploadId)}/finish`, {
    method: "POST",
    body: background ? { reset, share, background } : { reset, share },
    headers: signedAs(as),
    signal,
  });
}

export function cancelUpload(
  uploadId: string,
  { signal, as }: SendOptions = {}
): Promise<UploadCancelledResponse> {
  return apiFetch(`${UPLOADS}/${encodeURIComponent(uploadId)}`, { method: "DELETE", headers: signedAs(as), signal });
}

export interface UploadInPartsOptions extends SendOptions {
  reset?: boolean;
  share?: boolean;
  /** Called with (0, total) once the server says how many parts, then after each part. */
  onProgress?: (sentParts: number, totalParts: number) => void;
  /**
   * The token the clean-up cancel goes out with when the upload is given up,
   * or null to send none. Without it, whoever is signed in is sent.
   */
  cancelAs?: () => string | null;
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

async function finishWhenFree(uploadId: string, reset: boolean, share: boolean, options: SendOptions): Promise<SentFiles> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await finishUpload(uploadId, reset, share, options);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 503 || attempt >= FINISH_TRIES) throw e;
      await pause(FINISH_WAIT_MS, options.signal);
    }
  }
}

/** Send one file in parts and add it, as `ingestFiles` would for a small one. */
export async function uploadInParts(
  file: File,
  { reset = false, share = false, onProgress, background, signal, as, cancelAs }: UploadInPartsOptions = {}
): Promise<SentFiles> {
  const { upload_id, part_size, parts } = await createUpload(file.name, file.size, { signal, as });
  try {
    onProgress?.(0, parts);
    for (let n = 0; n < parts; n++) {
      const start = n * part_size;
      await sendUploadPart(upload_id, n, file.slice(start, start + part_size), { signal, as });
      onProgress?.(n + 1, parts);
    }
    return await finishWhenFree(upload_id, reset, share, { background, signal, as });
  } catch (e) {
    // Otherwise the parts sit on the server, counting against what this person
    // may have waiting, until they are swept away an hour later. No signal:
    // this must still go out when the caller aborted.
    const token = cancelAs ? cancelAs() : undefined;
    if (token !== null) await cancelUpload(upload_id, { as: token === undefined ? undefined : () => token }).catch(() => {});
    throw e;
  }
}
