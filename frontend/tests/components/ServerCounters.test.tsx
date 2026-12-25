import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import { AppFrame } from "@/components/layout/AppFrame";
import { SettingsDashboard } from "@/components/settings/SettingsDashboard";
import { HOSTED } from "../setup/serverSetup";

// The server's counters add up what everyone does, so the server gives them to
// the admin only. A member's pages must not ask for them, or show a failure.

const auth = vi.hoisted(() => ({ is_admin: false, path: "/dashboard" }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({
    status: "authenticated",
    ready: true,
    user: { id: "u", email: "u@example.com", is_admin: auth.is_admin },
    logout: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => auth.path,
  useRouter: () => ({ replace: () => {}, push: () => {} }),
}));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const SERVER_COUNTERS = /\/api\/v1\/(metrics|cache|traces)\//;

const REPLIES: Array<[RegExp, object]> = [
  [/\/auth\/me\/stats$/, { stats: { searches: 4, asks: 2, retrievals: 4, documents_ingested: 1, chunks_ingested: 3, cache_hits: 0, tokens_generated: 0 }, request_id: "r" }],
  [/\/metrics\/snapshot$/, { uptime_s: 60, counters: { retrievals_total: 42 }, gauges: {}, labeled_counters: {}, histograms: {}, labeled_histograms: {}, ring_buffer_sizes: {}, request_id: "r" }],
  [/\/cache\/stats$/, { backend: "memory", hits: 3, misses: 1, sets: 1, deletes: 0, errors: 0, hit_ratio: 0.75, request_id: "r" }],
  [/\/status$/, { app_name: "The RAG Observatory", app_version: "1.0", vector_store_backend: "faiss", embedder_model: "e5", reranker_enabled: false, expansion_enabled: false, cache_backend: "memory", documents_ingested: 0, chunks_indexed: 0, uptime_s: 5, request_id: "r", library_problem: null }],
  [/\/documents$/, { documents: [], total_documents: 0, total_chunks: 0, request_id: "r" }],
  [/\/ingest\/jobs$/, { jobs: [], request_id: "r" }],
  [/\/study\/setup$/, HOSTED],
];

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  const reply = REPLIES.find(([pattern]) => pattern.test(url.split("?")[0]));
  return new Response(JSON.stringify(reply ? reply[1] : {}), { status: 200, headers: { "Content-Type": "application/json" } });
});

const asked = () => fetchMock.mock.calls.map(([input]) => String(input));

beforeEach(() => {
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("a member", () => {
  beforeEach(() => {
    auth.is_admin = false;
  });

  it("sees their own activity on the dashboard, and nothing about the server", async () => {
    auth.path = "/dashboard";
    await act(async () => { render(<DashboardPage />); });
    await waitFor(() => expect(screen.getByText("Questions asked").nextSibling).toHaveTextContent("2"));
    expect(screen.getByText("Your activity")).toBeInTheDocument();
    expect(screen.getByText("What you have done here.")).toBeInTheDocument();
    expect(screen.queryByText("This server")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(asked().some((url) => url.endsWith("/api/v1/auth/me/stats"))).toBe(true);
    expect(asked().filter((url) => SERVER_COUNTERS.test(url))).toEqual([]);
  });

  it("reads how the server is set up in the settings, which ask for no counters", async () => {
    auth.path = "/settings";
    window.history.replaceState(null, "", "/settings?tab=status");
    await act(async () => { render(<AppFrame><SettingsDashboard /></AppFrame>); });
    expect(await screen.findByRole("region", { name: "Limits" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(asked().filter((url) => SERVER_COUNTERS.test(url))).toEqual([]);
  });
});

describe("the admin", () => {
  beforeEach(() => {
    auth.is_admin = true;
  });

  it("still sees how the server is doing on the dashboard", async () => {
    auth.path = "/dashboard";
    await act(async () => { render(<DashboardPage />); });
    expect(await screen.findByText(/^Counted since it started, 1m 0s ago\./)).toBeInTheDocument();
    expect(screen.getByText("This server")).toBeInTheDocument();
    expect(screen.getByText("What you have done here, and how the server is doing.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(asked().some((url) => url.endsWith("/api/v1/metrics/snapshot"))).toBe(true);
  });

  it("still sees the cache in the server settings", async () => {
    auth.path = "/settings";
    window.history.replaceState(null, "", "/settings?tab=status");
    await act(async () => { render(<AppFrame><SettingsDashboard /></AppFrame>); });
    expect(await screen.findByText("Cache")).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();
    expect(asked().some((url) => url.endsWith("/api/v1/cache/stats"))).toBe(true);
  });
});
