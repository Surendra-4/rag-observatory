import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { askApi } from "@/lib/api";
import { useStreamingAsk } from "@/lib/hooks/useStreamingAsk";

const SOURCES = [{ text: "Guests may stay three weeks.", hybrid_score: 0.03, rrf_score: 0.03, metadata: {} }];

describe("useStreamingAsk restore", () => {
  it("shows a saved answer as finished, without a request", () => {
    const stream = vi.spyOn(askApi, "streamAsk");
    const { result } = renderHook(() => useStreamingAsk());
    act(() => result.current.restore({ answer: "Three weeks [1].", sources: SOURCES, searchQuery: "guest stay", errorMessage: null, cutShort: "room" }));

    expect(result.current).toMatchObject({ state: "done", answer: "Three weeks [1].", sources: SOURCES, searchQuery: "guest stay", errorMessage: null, cutShort: "room", metrics: null });
    expect(stream).not.toHaveBeenCalled();
  });

  it("shows a saved failure as failed, with its passages", () => {
    const { result } = renderHook(() => useStreamingAsk());
    act(() => result.current.restore({ answer: "", sources: SOURCES, searchQuery: null, errorMessage: "The model took too long.", cutShort: null }));
    expect(result.current).toMatchObject({ state: "error", errorMessage: "The model took too long.", sources: SOURCES });

    act(() => result.current.reset());
    expect(result.current).toMatchObject({ state: "idle", answer: "", sources: [], errorMessage: null });
  });
});
