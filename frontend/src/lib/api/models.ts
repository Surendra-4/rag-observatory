import { apiFetch } from "./client";
import { fieldsOf, parseSseStream } from "./sse";
import type {
  ActiveModelResponse,
  ApiKeyStatusResponse,
  ConnectionValidationResponse,
  ModelListResponse,
  ProvidersResponse,
} from "./types";

export function listProviders(): Promise<ProvidersResponse> {
  return apiFetch("/api/v1/models/providers");
}

export function listInstalled(provider: string): Promise<ModelListResponse> {
  return apiFetch(`/api/v1/models/offline/installed?provider=${encodeURIComponent(provider)}`);
}

export function listCatalog(provider: string): Promise<ModelListResponse> {
  return apiFetch(`/api/v1/models/offline/catalog?provider=${encodeURIComponent(provider)}`);
}

/** Pull a model, streaming progress events (`progress` / `done` / `error`). Resolves when the stream ends. */
export async function installModel(
  name: string,
  provider: string,
  onEvent: (event: string, data: Record<string, unknown>) => void
): Promise<void> {
  const res = await apiFetch<Response>("/api/v1/models/offline/install", {
    method: "POST",
    body: { name, provider },
    rawResponse: true,
  });
  if (!res.body) return;

  for await (const evt of parseSseStream(res.body)) {
    // One without readable fields still counts: an "error" is a failure also when it does not say of what.
    onEvent(evt.event || "message", (evt.data && fieldsOf(evt)) || {});
  }
}

export function deleteModel(
  name: string,
  provider: string
): Promise<{ deleted: boolean; name: string; request_id: string }> {
  return apiFetch(
    `/api/v1/models/offline/${encodeURIComponent(name)}?provider=${encodeURIComponent(provider)}`,
    { method: "DELETE" }
  );
}

export function listOnlineModels(provider: string): Promise<ModelListResponse> {
  return apiFetch(`/api/v1/models/online/${encodeURIComponent(provider)}`);
}

export function setApiKey(provider: string, apiKey: string): Promise<ApiKeyStatusResponse> {
  return apiFetch(`/api/v1/models/online/${encodeURIComponent(provider)}/key`, {
    method: "PUT",
    body: { api_key: apiKey },
  });
}

export function deleteApiKey(provider: string): Promise<ApiKeyStatusResponse> {
  return apiFetch(`/api/v1/models/online/${encodeURIComponent(provider)}/key`, { method: "DELETE" });
}

export function validateConnection(provider: string): Promise<ConnectionValidationResponse> {
  return apiFetch(`/api/v1/models/online/${encodeURIComponent(provider)}/validate`, { method: "POST" });
}

export function getActiveModel(): Promise<ActiveModelResponse> {
  return apiFetch("/api/v1/models/active");
}

/** All there is to choose: the server refuses a request that holds anything else. */
export interface SelectModelBody {
  provider: string;
  model: string;
  base_url?: string | null;
  request_timeout_s?: number;
}

export function selectModel(body: SelectModelBody): Promise<ActiveModelResponse> {
  return apiFetch("/api/v1/models/select", { method: "POST", body });
}
