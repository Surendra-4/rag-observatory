import { apiFetch } from "./client";
import type { SearchRequest, SearchResponse } from "./types";

export function searchDocuments(req: SearchRequest): Promise<SearchResponse> {
  return apiFetch("/api/v1/search", { method: "POST", body: req });
}
