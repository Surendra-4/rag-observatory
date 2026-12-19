import { ApiError } from "@/lib/api/errors";
import type { IngestionResponse } from "@/lib/api/types";
import { plural } from "./format";

/**
 * The most one request may carry on the hosted site. Vercel refuses a request
 * body over 4.5 MB, and the multipart wrapping around the files (boundaries,
 * part headers, the other form fields) adds a little, so stay half a megabyte under.
 */
export const REQUEST_BYTES = 4 * 1024 * 1024;

export type PlannedRequest =
  /** Small files sent together in one ordinary request. */
  | { kind: "files"; files: File[] }
  /** One big file, sent a few megabytes at a time. */
  | { kind: "parts"; file: File };

export interface UploadPlan {
  /** Over the server's limit, so not sent at all. */
  tooBig: File[];
  /** To send one after another, in this order. */
  requests: PlannedRequest[];
}

/**
 * Split the chosen files into requests the server will accept.
 *
 * Not hosted: everything goes in one request, as it always has. Hosted: a file
 * over `REQUEST_BYTES` goes in parts, and small files are packed in the order
 * chosen into requests of at most `REQUEST_BYTES`. A request sits where its
 * first file was chosen. `maxUploadBytes` is unknown (null) until the server
 * has said, and then nothing is refused here.
 */
export function planUpload(
  files: File[],
  { hosted, maxUploadBytes }: { hosted: boolean; maxUploadBytes?: number | null }
): UploadPlan {
  const tooBig = maxUploadBytes != null ? files.filter((f) => f.size > maxUploadBytes) : [];
  const sendable = files.filter((f) => !tooBig.includes(f));
  if (!hosted) return { tooBig, requests: sendable.length ? [{ kind: "files", files: sendable }] : [] };

  const requests: PlannedRequest[] = [];
  let open: File[] | null = null;
  let openBytes = 0;
  for (const file of sendable) {
    if (file.size > REQUEST_BYTES) {
      requests.push({ kind: "parts", file });
      continue;
    }
    if (!open || openBytes + file.size > REQUEST_BYTES) {
      open = [];
      openBytes = 0;
      requests.push({ kind: "files", files: open });
    }
    open.push(file);
    openBytes += file.size;
  }
  return { tooBig, requests };
}

/** Several responses read as one: every file added, from first to last, and the library as the last left it. */
export function combineResults(results: IngestionResponse[]): IngestionResponse | null {
  if (!results.length) return null;
  return {
    ...results[results.length - 1],
    successes: results.flatMap((r) => r.successes),
    failures: results.flatMap((r) => r.failures),
    chunks: results.reduce((sum, r) => sum + r.chunks, 0),
  };
}

/**
 * A failed request said in plain words, about the files it carried. A dropped
 * connection becomes which file did not finish and what to do; a message from
 * the server is already plain, so it stays, with the file's name in front when
 * it was about one file. An `ApiError` stays one, so its request reference is still shown.
 */
export function explainFailure(error: unknown, files: File[], retryLabel: string): Error {
  const e = error instanceof Error ? error : new Error(String(error));
  const one = files.length === 1 ? files[0].name : null;
  let message: string;
  if (e instanceof ApiError && e.status === 0) {
    const which = one ?? `${files[0].name} and ${plural(files.length - 1, "other file")}`;
    message = `${which} did not finish uploading. Check your connection, then press “${retryLabel}” to try again.`;
  } else {
    message = one && !e.message.includes(one) ? `${one}: ${e.message}` : e.message;
  }
  return e instanceof ApiError
    ? new ApiError({ status: e.status, code: e.code, message, requestId: e.requestId, details: e.details })
    : new Error(message);
}
