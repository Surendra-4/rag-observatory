import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsPanel } from "@/components/settings/SettingsPanel";
import { cacheApi, statusApi, type CacheStatsResponse, type StatusResponse } from "@/lib/api";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", email: "admin@example.com", is_admin: true } }) }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const CONSEQUENCE = "One bad file can keep everyone on this server waiting.";

async function show(files_read: StatusResponse["files_read"]) {
  vi.spyOn(statusApi, "getStatus").mockResolvedValue({
    app_name: "The RAG Observatory", app_version: "1.0", vector_store_backend: "chromadb", embedder_model: "e5", reranker_enabled: false,
    expansion_enabled: false, cache_backend: "null", documents_ingested: 3, chunks_indexed: 9, uptime_s: 5, request_id: "r", files_read,
  } as StatusResponse);
  await act(async () => { render(<SettingsPanel />); });
}

beforeEach(() => {
  vi.spyOn(cacheApi, "getCacheStats").mockResolvedValue({ backend: "null", hits: 0, misses: 0, sets: 0, deletes: 0, errors: 0, hit_ratio: 0, request_id: "r" } as CacheStatsResponse);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ["together", "Its log says why."],
  ["off", "RAG_INGESTION__READ_APART is off"],
] as const)("tells the admin that the server reads files itself, and why (%s)", async (state, why) => {
  await show(state);
  expect(screen.getByText(CONSEQUENCE).nextSibling).toHaveTextContent(why);
});

it.each(["apart", null] as const)("says nothing where each file is read apart, or where the server does not say (%s)", async (state) => {
  await show(state);
  expect(screen.getByText("Reword the question")).toBeInTheDocument();
  expect(screen.queryByText(CONSEQUENCE)).toBeNull();
});
