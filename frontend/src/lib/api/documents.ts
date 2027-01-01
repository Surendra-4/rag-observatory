import { apiFetch } from "./client";
import type { DocumentsResponse } from "./types";

/** `not_cleaned`: how many places on the server may still hold some of the deleted text. 0 when all of it is gone. */
type Cleaned = { not_cleaned: number };

export function listDocuments(): Promise<DocumentsResponse> {
  return apiFetch("/api/v1/documents");
}

export function deleteDocument(
  docId: string
): Promise<Cleaned & { deleted: boolean; doc_id: string; chunks_removed: number; request_id: string }> {
  return apiFetch(`/api/v1/documents/${encodeURIComponent(docId)}`, { method: "DELETE" });
}

/** All of the caller's files. `kept_of_others`: how many files of other accounts stayed, told to the admin alone; 0 for anyone else, and where nobody signs in. */
export function resetIndex(): Promise<Cleaned & { cleared: boolean; kept_of_others: number; request_id: string }> {
  return apiFetch("/api/v1/index?confirm=true", { method: "DELETE" });
}
