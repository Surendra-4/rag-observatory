import { ApiError } from "@/lib/api/errors";
import type { IngestionResponse } from "@/lib/api/types";
import { asError } from "./asError";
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

interface UploadPlan {
  /** Over the server's limit, so not sent at all. */
  tooBig: File[];
  /** To send one after another, in this order. */
  requests: PlannedRequest[];
}

/**
 * Split the chosen files into requests the server will accept.
 *
 * Not hosted: everything goes in one request. Hosted: a file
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
    technical: results.flatMap((r) => r.technical ?? []),
    already_here: results.flatMap((r) => r.already_here ?? []),
    incomplete: results.flatMap((r) => r.incomplete ?? []),
    chunks: results.reduce((sum, r) => sum + r.chunks, 0),
    chunks_replaced: results.reduce((sum, r) => sum + (r.chunks_replaced ?? 0), 0),
    // Only the first of them can empty the library, so the last knows nothing of it.
    not_cleaned: results.reduce((sum, r) => sum + (r.not_cleaned ?? 0), 0),
  };
}

/** The answer to one file that the server refused for its size before it was sent: that file was not added, and those behind it can go on. */
export function refusedFile(name: string, { message, requestId }: ApiError): IngestionResponse {
  return { successes: [], failures: [{ path: name, reason: message }], chunks: 0, documents_ingested: 0, request_id: requestId ?? "" };
}

/**
 * A failed request said in plain words, about the files it carried (`names`).
 * A dropped connection becomes which file did not finish and what to do; a
 * message from the server is already plain, so it stays, with the file's name
 * in front when it was about one file. An `ApiError` stays one, so its request
 * reference is still shown.
 */
export function explainFailure(error: unknown, names: string[]): Error {
  const e = asError(error);
  const one = names.length === 1 ? names[0] : null;
  let message: string;
  if (e instanceof ApiError && e.status === 0) {
    const which = one ?? `${names[0]} and ${plural(names.length - 1, "other file")}`;
    message = `${which} did not finish uploading. Check your connection, then try again.`;
  } else {
    message = one && !e.message.includes(one) ? `${one}: ${e.message}` : e.message;
  }
  return e instanceof ApiError
    ? new ApiError({ status: e.status, code: e.code, message, requestId: e.requestId, details: e.details })
    : new Error(message, { cause: e });
}
