import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsPanel } from "@/components/settings/SettingsPanel";
import { cacheApi, statusApi, type CacheStatsResponse, type StatusResponse } from "@/lib/api";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", email: "admin@example.com", is_admin: true } }) }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

function status(passages_encrypted?: string): StatusResponse {
  return {
    app_name: "The RAG Observatory", app_version: "1.0", vector_store_backend: "database", embedder_model: "e5", reranker_enabled: false,
    expansion_enabled: false, cache_backend: "null", documents_ingested: 3, chunks_indexed: 9, uptime_s: 5, request_id: "r",
    hosted: true, ...(passages_encrypted ? { passages_encrypted } : {}),
  } as StatusResponse;
}

beforeEach(() => {
  vi.spyOn(cacheApi, "getCacheStats").mockResolvedValue({ backend: "null", hits: 0, misses: 0, sets: 0, deletes: 0, errors: 0, hit_ratio: 0, request_id: "r" } as CacheStatsResponse);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ["all", "A copy of the database can’t be read without this server’s key.", "RAG_SECRET_KEY"],
  ["some", "Anyone with a copy of the database can read some of the files.", "RAG_DATABASE__ENCRYPT_PASSAGES"],
  ["none", "Anyone with a copy of the database can read the files.", "RAG_DATABASE__ENCRYPT_PASSAGES"],
])("tells the admin of a hosted server what a copy of its database gives away, and then why (%s)", async (state, consequence, setting) => {
  vi.spyOn(statusApi, "getStatus").mockResolvedValue(status(state));
  await act(async () => { render(<SettingsPanel />); });
  expect(screen.getByText(consequence).nextSibling).toHaveTextContent(setting);
});

it("says nothing about it when the server does not: anyone but the admin, or a server with files on disk", async () => {
  const getStatus = vi.spyOn(statusApi, "getStatus").mockResolvedValue(status());
  await act(async () => { render(<SettingsPanel />); });
  expect(getStatus).toHaveBeenCalled();
  expect(screen.getByText("Reword the question")).toBeInTheDocument();
  expect(screen.queryByText(/copy of the database/)).toBeNull();
});
