import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TraceTable } from "@/components/dashboard/TraceTable";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const timings = {
  expanded_queries_count: 3,
  expansion_latency_ms: 40,
  per_strategy: [{ label: "vector:original", modality: "vector", candidate_count: 4, latency_ms: 12 }],
  fused_pool_size: 4,
  fusion_latency_ms: 1,
  final_result_count: 3,
  total_latency_ms: 160,
  from_cache: false,
};

// What the server sends the admin: their own search in full, someone else's without its words.
const own = { ...timings, someone_else: false, original_query: "Where do camels live?", expanded_queries: ["Where do camels live?", "Camel habitat?", "Where are camels found?"] };
const theirs = { ...timings, someone_else: true, total_latency_ms: 230 };

function respond(traces: object[]) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ request_id: "r", limit: 20, traces }), {
    status: 200, headers: { "Content-Type": "application/json" },
  }));
}

describe("TraceTable", () => {
  it("shows the admin's own question and only the timings of someone else's search", async () => {
    respond([own, theirs]); // as the server sends them: oldest first
    render(<TraceTable />);

    await waitFor(() => expect(screen.getByText("Where do camels live?")).toBeInTheDocument());
    const [someoneElses, mine] = screen.getAllByRole("button", { expanded: false }); // shown newest first
    expect(mine).toHaveTextContent("160 ms");
    expect(someoneElses).toHaveTextContent("Someone else’s search");
    expect(someoneElses).toHaveTextContent("230 ms");
    expect(screen.getByText(/of other people’s searches, only the timings/)).toBeInTheDocument();

    fireEvent.click(someoneElses);
    expect(someoneElses).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Search: vector:original")).toBeInTheDocument(); // the same timing bars
    expect(screen.getByText("2")).toBeInTheDocument(); // other wordings: the question itself is not one
    expect(screen.getByText(/"someone_else": true/).textContent).not.toMatch(/original_query/); // raw data: what was sent
  });
});
