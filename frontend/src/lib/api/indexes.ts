import { apiFetch } from "./client";
import type {
  CompatibilityReport,
  IndexListResponse,
  JobAcceptedResponse,
  RecipeSpec,
  RecipeValidation,
} from "./types";

export function listRecipes(): Promise<{ recipes: RecipeSpec[]; request_id: string }> {
  return apiFetch("/api/v1/indexes/recipes");
}

export function validateRecipe(
  body: { recipe: string; params?: Record<string, number>; dim: number; n_vectors?: number },
  signal?: AbortSignal
): Promise<{ validation: RecipeValidation; request_id: string }> {
  return apiFetch("/api/v1/indexes/recipes/validate", { method: "POST", body, signal });
}

export function listIndexes(): Promise<IndexListResponse> {
  return apiFetch("/api/v1/indexes");
}

export interface CreateIndexBody {
  name: string;
  backend?: string;
  index_type?: string;
  build_params?: Record<string, number>;
  search_params?: Record<string, number>;
  make_active?: boolean;
  overwrite?: boolean;
  description?: string;
}

export function createIndex(body: CreateIndexBody): Promise<JobAcceptedResponse> {
  return apiFetch("/api/v1/indexes", { method: "POST", body });
}

export function benchmarkRecipes(
  body: { recipes: string[]; k?: number; params?: Record<string, Record<string, number>>; persist?: boolean }
): Promise<JobAcceptedResponse> {
  return apiFetch("/api/v1/indexes/benchmark", { method: "POST", body });
}

export interface IndexActionResult {
  index_name: string;
  action: string;
  active?: string | null;
  request_id: string;
}

export function switchIndex(name: string): Promise<IndexActionResult> {
  return apiFetch(`/api/v1/indexes/${encodeURIComponent(name)}/switch`, { method: "POST" });
}

/** Revert live retrieval to the default (ingestion-time) store. */
export function activateDefault(): Promise<IndexActionResult> {
  return apiFetch("/api/v1/indexes/activate-default", { method: "POST" });
}

/** `not_cleaned`: 1 where its files could not be removed and may still hold text, or else 0. */
export function deleteIndex(name: string): Promise<{ index_name: string; action: string; not_cleaned: number; request_id: string }> {
  return apiFetch(`/api/v1/indexes/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export function getCompatibility(name: string): Promise<{ report: CompatibilityReport; request_id: string }> {
  return apiFetch(`/api/v1/indexes/${encodeURIComponent(name)}/compatibility`);
}
