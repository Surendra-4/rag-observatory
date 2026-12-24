import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsPanel } from "@/components/dashboard/SettingsPanel";
import { cacheApi, statusApi, type CacheStatsResponse, type StatusResponse } from "@/lib/api";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u", email: "admin@example.com", is_admin: true } }) }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const LINE = "Encrypted in the database";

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
  ["all", "All files", "A copy of the database cannot be read without this server's key (VFR_SECRET_KEY)."],
  [
    "some", "Some files",
    "Files added while encryption was off can be read from a copy of the database until the server restarts with VFR_DATABASE__ENCRYPT_PASSAGES on.",
  ],
  ["none", "No files", "Anyone with a copy of the database can read the files; set VFR_DATABASE__ENCRYPT_PASSAGES to encrypt them."],
])("tells the admin of a hosted server whether the stored files are encrypted (%s)", async (state, value, sentence) => {
  vi.spyOn(statusApi, "getStatus").mockResolvedValue(status(state));
  await act(async () => { render(<SettingsPanel />); });
  expect(screen.getByText(LINE).closest("div")).toHaveTextContent(`${LINE}${value}`);
  expect(screen.getByText(sentence)).toBeInTheDocument();
});

it("says nothing about it when the server does not: anyone but the admin, or a server with files on disk", async () => {
  const getStatus = vi.spyOn(statusApi, "getStatus").mockResolvedValue(status());
  await act(async () => { render(<SettingsPanel />); });
  expect(getStatus).toHaveBeenCalled();
  expect(screen.getByText("Other wordings")).toBeInTheDocument();
  expect(screen.queryByText(LINE)).toBeNull();
  expect(screen.queryByText(/copy of the database/)).toBeNull();
});
