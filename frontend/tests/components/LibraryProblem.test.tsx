import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FilesPage from "@/app/files/page";
import { SettingsPanel } from "@/components/settings/SettingsPanel";
import { cacheApi, documentsApi, ingestApi, statusApi, type CacheStatsResponse, type StatusResponse } from "@/lib/api";
import { UploadsProvider } from "@/lib/uploads/UploadsContext";

// Kept in one place so the page sees the same values on every render.
const ask = vi.hoisted(() => ({ library: [], lookIn: null, refreshLibrary: () => {}, setLookIn: () => {} }));

const who = vi.hoisted(() => ({ is_admin: true }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ user: { id: "u", email: "someone@example.com", is_admin: who.is_admin } }),
}));
vi.mock("@/lib/ask/AskContext", () => ({ useAsk: () => ask }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/files" }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const HEADING = "The stored files could not be opened";
const REASON = "The saved library is damaged, so the server started without it.";

function status(library_problem: string | null): StatusResponse {
  return {
    app_name: "The RAG Observatory", app_version: "1.0", vector_store_backend: "faiss", embedder_model: "e5", embedder_dimension: 384, reranker_enabled: false,
    expansion_enabled: false, cache_backend: "null", documents_ingested: 0, chunks_indexed: 0, uptime_s: 5, request_id: "r", library_problem,
  };
}

beforeEach(() => {
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  vi.spyOn(ingestApi, "listIngestJobs").mockResolvedValue({ jobs: [], request_id: "r" });
  vi.spyOn(cacheApi, "getCacheStats").mockResolvedValue({ backend: "null", hits: 0, misses: 0, sets: 0, deletes: 0, errors: 0, hit_ratio: 0, request_id: "r" } as CacheStatsResponse);
});

afterEach(() => {
  vi.restoreAllMocks();
  who.is_admin = true;
});

it("tells a member that the files could not be opened, in the server's one sentence", async () => {
  who.is_admin = false;
  const sentence = "The files stored on this server could not be opened, so nothing can be searched or added until the admin fixes that.";
  vi.spyOn(statusApi, "getStatus").mockResolvedValue(status(sentence));
  await act(async () => { render(<UploadsProvider account="u"><FilesPage /></UploadsProvider>); });
  expect(screen.getByRole("alert")).toHaveTextContent(sentence);
  // No heading: it would only say the same thing twice.
  expect(screen.queryByText(HEADING)).toBeNull();
});

describe.each([
  ["the Files page", () => <UploadsProvider account="u"><FilesPage /></UploadsProvider>],
  ["Settings, Server", () => <SettingsPanel />],
])("on %s", (_, page) => {
  it("says when the server could not open the stored files, and why", async () => {
    vi.spyOn(statusApi, "getStatus").mockResolvedValue(status(REASON));
    await act(async () => { render(page()); });
    const notice = screen.getByText(HEADING).closest("[role=alert]");
    expect(notice).toHaveTextContent(REASON);
  });

  it("says nothing when they opened", async () => {
    const getStatus = vi.spyOn(statusApi, "getStatus").mockResolvedValue(status(null));
    await act(async () => { render(page()); });
    expect(getStatus).toHaveBeenCalled();
    expect(screen.queryByText(HEADING)).toBeNull();
  });
});
