import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TraceTable } from "@/components/dashboard/TraceTable";

const fetchMock = vi.fn();
const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const list = (label: string, latency_ms: number, candidate_count = 10) => ({ label, modality: label.split(":")[0], candidate_count, latency_ms });

/** An ordinary search: the question as it was asked, no second reading. */
const ordinary = {
  expanded_queries_count: 0,
  hyde_documents_count: 0,
  strategies_used: [] as string[],
  expansion_errors_count: 0,
  expansion_latency_ms: 0,
  per_strategy: [list("vector:original", 12), list("bm25:original", 3, 4)],
  fused_pool_size: 5,
  fusion_latency_ms: 0.0412,
  reranker_used: false,
  rerank_input_size: 0,
  rerank_output_size: 0,
  rerank_latency_ms: 0,
  final_result_count: 5,
  total_latency_ms: 164,
  from_cache: false,
};
/** One with everything the admin can turn on. */
const reworded = {
  ...ordinary,
  expanded_queries_count: 3,
  hyde_documents_count: 1,
  strategies_used: ["multi_query", "hyde"],
  expansion_latency_ms: 90,
  per_strategy: [
    ...ordinary.per_strategy, list("vector:variant_1", 11), list("bm25:variant_1", 2),
    list("vector:variant_2", 10), list("bm25:variant_2", 1), list("vector:hyde_0", 9),
  ],
  fused_pool_size: 23,
  reranker_used: true,
  rerank_input_size: 23,
  rerank_output_size: 5,
  rerank_latency_ms: 40,
};

// What the server sends the admin: their own search in full, someone else's without its words.
const own = { id: "a", ...ordinary, someone_else: false, original_query: "Where do camels live?" };
const theirs = { id: "b", ...ordinary, someone_else: true, total_latency_ms: 230 };

function respond(traces: object[], left_out = 0) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ request_id: "r", limit: 20, traces, left_out }), {
    status: 200, headers: { "Content-Type": "application/json" },
  }));
}

/** Opens the one search there is, and gives what it then says. */
async function opened(trace: object): Promise<HTMLElement> {
  respond([trace]);
  render(<TraceTable />);
  const button = await screen.findByRole("button", { expanded: false });
  fireEvent.click(button);
  return button.parentElement!;
}

const parts = (search: HTMLElement) => within(search).queryAllByRole("listitem").map((part) => part.textContent);
const fact = (search: HTMLElement, name: string) => within(search).getAllByText(name).find((el) => el.tagName === "DT")!.nextSibling!.textContent;

describe("TraceTable", () => {
  it("shows the admin's own question, and only how someone else's search ran", async () => {
    respond([own, theirs]); // as the server sends them: oldest first
    render(<TraceTable />);

    await waitFor(() => expect(screen.getByText("Where do camels live?")).toBeInTheDocument());
    const [someoneElses, mine] = screen.getAllByRole("button", { expanded: false }); // shown newest first
    expect(mine).toHaveTextContent("160 ms");
    expect(someoneElses).toHaveTextContent("Someone else’s search");
    expect(someoneElses).toHaveTextContent("230 ms");
    expect(screen.getByText(/with the words of only your own questions\.$/)).toBeInTheDocument();

    fireEvent.click(someoneElses);
    expect(someoneElses).toHaveAttribute("aria-expanded", "true");
    expect(parts(someoneElses.parentElement!)).toHaveLength(3); // the same parts
    expect(screen.getByText(/"someone_else": true/).textContent).not.toMatch(/original_query/); // raw data: what was sent
  });

  it("says how many searches there were in all, not only how many are listed", async () => {
    respond([own, theirs]);
    render(<TraceTable total={1234} />);
    expect(await screen.findByText("1,234 searches.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(2);
  });

  it("does not show when a search ran, even if the server were to say", async () => {
    respond([{ ...own, at: 1_766_000_000 }, { ...theirs, at: 1_766_000_060 }]);
    const { container } = render(<TraceTable />);
    const [someoneElses, mine] = await screen.findAllByRole("button", { expanded: false });
    expect(container.querySelector("time")).toBeNull();
    expect(someoneElses.firstElementChild).toHaveTextContent(/^Someone else’s search$/);
    expect(mine.firstElementChild).toHaveTextContent(/^Where do camels live\?$/);
  });

  it("has everything it reads from what the server sends of someone else's search", async () => {
    const sent = server("retrieval_trace.py").match(/_HOW_IT_RAN = \(([\s\S]*?)\n\)/)![1].match(/"\w+"/g)!.map((name) => name.slice(1, -1));
    expect(Object.keys(theirs).sort()).toEqual([...sent, "id", "per_strategy", "someone_else"].sort());
    expect((await opened({ ...theirs, ...reworded })).textContent).not.toMatch(/undefined|NaN|null/);
  });

  it("times the parts of an ordinary search, by the names they have everywhere else", async () => {
    const search = await opened(own);
    expect(parts(search)).toEqual(["Meaning search 10 found12 ms", "Word search 4 found3 ms", "Merge0.041 ms"]);
    expect(fact(search, "Passages")).toBe("5 kept"); // the merge passed on no more than were asked for
    expect(fact(search, "Second reading")).toBe("Did not run");
    expect(fact(search, "Other wordings")).toBe("None");

    // As the server has it: every phrasing, the question itself included, goes through one method that times both lists and their merge.
    const pipeline = server("rag_pipeline.py").split(/^ {4}(?=def )/m);
    const method = (name: string) => pipeline.find((code) => code.startsWith(`def ${name}(`))!;
    expect(method("search")).toContain('self._search_phrasing("original", query, pool_size,');
    expect(method("_search_phrasing")).toMatch(/trace\.per_strategy \+= \[\n\s+StrategyCandidates\(f"vector:\{name\}".*\n\s+StrategyCandidates\(f"bm25:\{name\}"/);
    const timedIn = (field: string) => pipeline.filter((code) => code.includes(`trace.${field}`)).map((code) => code.match(/^def (\w+)/)![1]);
    expect(["expansion_latency_ms", "per_strategy", "fusion_latency_ms", "rerank_latency_ms"].map(timedIn)).toEqual([
      ["_expanded_search"], ["_search_phrasing", "_expanded_search"], ["_search_phrasing", "_expanded_search"], ["_rerank"],
    ]);
  });

  it("tells the lists of a reworded search apart, and names what the admin turned on", async () => {
    const search = await opened({ ...own, ...reworded });
    expect(parts(search)).toEqual([
      "Reword the question90 ms", "Meaning search 10 found12 ms", "Word search 4 found3 ms",
      "Meaning search, other wording 1 10 found11 ms", "Word search, other wording 1 10 found2 ms",
      "Meaning search, other wording 2 10 found10 ms", "Word search, other wording 2 10 found1 ms",
      "Meaning search, imagined answer 1 10 found9 ms", "Merge0.041 ms", "Second reading40 ms",
    ]);
    const line = within(search).getByRole("button", { expanded: true });
    for (const name of ["Second reading", "Other wordings", "Imagined answer", "5 kept"]) expect(line).toHaveTextContent(name);
    expect(line).not.toHaveTextContent(/multi_query|hyde/);
    expect(fact(search, "Other wordings")).toBe("2"); // the question itself is not one
    expect(fact(search, "Passages")).toBe("23 after the merge, 5 kept");
    expect(fact(search, "Second reading")).toBe("23 read, 5 kept");

    // The server's own words for them.
    expect(server("query_expansion/multi_query.py")).toContain('name = "multi_query"');
    expect(server("query_expansion/hyde.py")).toContain('name = "hyde"');
    expect(server("rag_pipeline.py")).toContain('"original" if idx == 0 else f"variant_{idx}"');
    expect(server("rag_pipeline.py")).toContain('f"vector:hyde_{idx}"');
  });

  it("shows no name out of the server's code for what is newer than this page", async () => {
    const search = await opened({ ...own, strategies_used: ["step_back"], per_strategy: [list("graph:original", 1), list("bm25:step_0", 2)] });
    expect(within(search).getByRole("button", { expanded: true })).toHaveTextContent("A way of rewording this page does not know yet");
    expect(parts(search).slice(0, 2)).toEqual(["A search this page does not know yet 10 found1 ms", "Word search, a wording this page does not know yet 10 found2 ms"]);
  });

  it.each([
    ["came from the cache", { from_cache: true, final_result_count: 5 }, "This search was answered from the cache, so nothing was searched or merged.", "Yes"],
    ["had nothing to search", { final_result_count: 0 }, "There was no file to search.", "No"],
  ])("says why a search that %s has no parts", async (_, how, why, fromCache) => {
    const search = await opened({ ...own, per_strategy: [], fused_pool_size: 0, fusion_latency_ms: 0, ...how });
    expect(within(search).getByText(why)).toBeInTheDocument();
    expect(parts(search)).toEqual([]);
    expect(fact(search, "Passages")).toBe(`${how.final_result_count} kept`); // never "5 of 0"
    expect(fact(search, "From the cache")).toBe(fromCache);
  });

  it("asks for another number of searches at once, not when it would next refresh", async () => {
    respond([own]);
    render(<TraceTable />);
    await screen.findByText("Where do camels live?");
    respond([own, theirs]);
    fireEvent.change(screen.getByLabelText("Show the latest"), { target: { value: "50" } });
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get("limit"))).toEqual(["20", "50"]);
    expect(await screen.findByText("Someone else’s search")).toBeInTheDocument();
  });

  it("keeps the search that was opened open when a newer one comes in above it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    respond([own]);
    render(<TraceTable />);
    fireEvent.click(await screen.findByRole("button", { expanded: false }));
    respond([own, theirs]);
    act(() => void vi.advanceTimersByTime(5000));
    expect(await screen.findByRole("button", { expanded: false })).toHaveTextContent("Someone else’s search");
    expect(screen.getByRole("button", { expanded: true })).toHaveTextContent("Where do camels live?");
  });
});

it("says how many older searches did not fit in the server’s answer", async () => {
  respond([own], 1);
  const { unmount } = render(<TraceTable />);
  await screen.findByText("1 older search did not fit here, because the questions are so long.");
  unmount();
  respond([own]);
  render(<TraceTable />);
  await screen.findByText("Where do camels live?");
  expect(screen.queryByText(/did not fit here/)).toBeNull();
});
