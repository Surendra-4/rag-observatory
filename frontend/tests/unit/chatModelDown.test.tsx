import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useStreamingAsk } from "@/lib/hooks/useStreamingAsk";

/** What the server streams when the chat model fails after the search: tests/test_chat_model_down.py holds it to that, for each way. */
const SOURCES = [{ text: "Penguins eat fish.", chars: 18, chunk_id: "doc_1:0:a", doc_id: "doc_1", hybrid_score: 1 }];
const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const METRICS = { retrieval_time_ms: 50, generation_time_ms: 50, total_time_ms: 100, num_context_docs: 1 };

function streams(...events: string[]) {
  const body = () => new ReadableStream({ start(at) { for (const one of events) at.enqueue(new TextEncoder().encode(one)); at.close(); } });
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(body(), { status: 200, headers: { "Content-Type": "text/event-stream" } }));
}

afterEach(() => { vi.restoreAllMocks(); });

describe("an answer that the chat model did not write", () => {
  it.each([
    ["before the first word", []],
    ["in the middle of it", [event("token", { token: "Penguins eat" })]],
  ])("leaves the passages, and the reason in the place of the answer: %s", async (_, words) => {
    const why = "Anthropic temporarily unavailable (HTTP 529).";
    streams(event("sources", { sources: SOURCES, search_query: "fish" }), ...words, event("error", { message: why }), event("done", { answer: "", cut_short: false, metrics: METRICS }));
    const { result } = renderHook(() => useStreamingAsk());
    await act(() => result.current.start({ query: "What do they eat?" }));
    expect(result.current).toMatchObject({ state: "error", errorMessage: why });
    expect(result.current.sources.map(({ text }) => text)).toEqual(["Penguins eat fish."]);

    // Asked again once it answers: nothing of the failure stays.
    streams(event("sources", { sources: SOURCES, search_query: "fish" }), event("token", { token: "Fish [1]." }), event("done", { answer: "Fish [1].", cut_short: false, metrics: METRICS }));
    await act(() => result.current.start({ query: "What do they eat?" }));
    expect(result.current).toMatchObject({ state: "done", errorMessage: null, answer: "Fish [1]." });
  });
});
