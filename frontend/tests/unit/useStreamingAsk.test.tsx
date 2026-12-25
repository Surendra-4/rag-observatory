import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

// `vi.hoisted` ensures this is created BEFORE the vi.mock factory runs
// (mocks are hoisted to the top of the file before any other imports).
const mocks = vi.hoisted(() => ({
  streamAsk: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<object>("@/lib/api");
  return {
    ...real,
    askApi: { streamAsk: mocks.streamAsk },
  };
});

import { useStreamingAsk } from "@/lib/hooks/useStreamingAsk";

// Helper: produce an async generator yielding a scripted event list.
async function* scriptedEvents(events: unknown[]) {
  for (const evt of events) {
    yield evt;
  }
}

beforeEach(() => {
  mocks.streamAsk.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useStreamingAsk", () => {
  it("starts in idle and exposes empty defaults", () => {
    const { result } = renderHook(() => useStreamingAsk());
    expect(result.current.state).toBe("idle");
    expect(result.current.answer).toBe("");
    expect(result.current.sources).toEqual([]);
    expect(result.current.metrics).toBeNull();
  });

  it("accumulates tokens and finalizes on done", async () => {
    mocks.streamAsk.mockReturnValue(
      scriptedEvents([
        { type: "sources", request_id: "x", sources: [{ text: "src1" }] },
        { type: "token", token: "Hel" },
        { type: "token", token: "lo " },
        { type: "token", token: "world" },
        {
          type: "done",
          request_id: "x",
          answer: "Hello world",
          metrics: {
            retrieval_time_ms: 10,
            generation_time_ms: 50,
            total_time_ms: 60,
            num_context_docs: 1,
          },
        },
      ])
    );

    const { result } = renderHook(() => useStreamingAsk());

    await act(async () => {
      await result.current.start({ query: "hi" });
    });

    await waitFor(() => {
      expect(result.current.state).toBe("done");
    });
    expect(result.current.answer).toBe("Hello world");
    expect(result.current.sources).toHaveLength(1);
    expect(result.current.metrics?.total_time_ms).toBe(60);
  });

  it("surfaces error events", async () => {
    mocks.streamAsk.mockReturnValue(
      scriptedEvents([
        { type: "sources", request_id: "x", sources: [] },
        { type: "error", message: "LLM exploded" },
      ])
    );

    const { result } = renderHook(() => useStreamingAsk());

    await act(async () => {
      await result.current.start({ query: "boom" });
    });

    await waitFor(() => {
      expect(result.current.state).toBe("error");
    });
    expect(result.current.errorMessage).toBe("LLM exploded");
  });

  it("keeps error state when a done event follows an error (LLM down)", async () => {
    // The server emits sources → error → done when retrieval succeeds but the
    // LLM is unreachable. `done` must not clobber the error, or the failure is
    // silently swallowed (empty answer, no explanation).
    mocks.streamAsk.mockReturnValue(
      scriptedEvents([
        { type: "sources", request_id: "x", sources: [{ text: "ctx", chunk_id: "c0" }] },
        { type: "error", message: "[Error communicating with Ollama: port 11434 refused]" },
        {
          type: "done",
          request_id: "x",
          answer: "",
          metrics: {
            retrieval_time_ms: 12, generation_time_ms: 0, total_time_ms: 12,
            num_context_docs: 1,
          },
        },
      ])
    );

    const { result } = renderHook(() => useStreamingAsk());
    await act(async () => {
      await result.current.start({ query: "q" });
    });

    await waitFor(() => {
      expect(result.current.state).toBe("error");
    });
    // Error preserved AND sources still available (retrieval succeeded).
    expect(result.current.errorMessage).toContain("11434");
    expect(result.current.sources).toHaveLength(1);
  });

  it("says in plain words that the connection failed, whatever the browser calls it", async () => {
    mocks.streamAsk.mockImplementation(async function* () { throw new TypeError("Failed to fetch"); });
    const { result } = renderHook(() => useStreamingAsk());
    await act(async () => { await result.current.start({ query: "q" }); });
    expect(result.current).toMatchObject({ state: "error", cutOff: true, errorMessage: "The server could not be reached. Check your connection and try again." });
  });

  describe("an answer that stops early", () => {
    const METRICS = { retrieval_time_ms: 1, generation_time_ms: 1, total_time_ms: 2, num_context_docs: 1 };
    const done = (answer: string, more = {}) => ({ type: "done", request_id: "x", answer, metrics: METRICS, ...more });
    const token = (text: string) => ({ type: "token", token: text });

    /** Writes `text`, then waits for `finish()`. */
    function gated(text: string, ...after: unknown[]) {
      let finish: () => void = () => {};
      const gate = new Promise<void>((resolve) => { finish = resolve; });
      mocks.streamAsk.mockImplementationOnce(async function* () {
        yield token(text);
        await gate;
        yield* after;
      });
      return () => act(async () => { finish(); });
    }

    async function run(...events: unknown[]) {
      mocks.streamAsk.mockReturnValueOnce(scriptedEvents(events));
      const { result } = renderHook(() => useStreamingAsk());
      await act(async () => { await result.current.start({ query: "q" }); });
      return result.current;
    }

    it("says so when the model ran out of room, and not when the answer is whole", async () => {
      expect(await run(token("Three"), done("Three", { cut_short: true }))).toMatchObject({ state: "done", answer: "Three", cutShort: "room", cutOff: false });
      expect(await run(token("Three"), done("Three", { cut_short: false }))).toMatchObject({ state: "done", cutShort: null });
      expect(await run(token("Three"), done("Three"))).toMatchObject({ state: "done", cutShort: null });
    });

    it("says so when the connection closed before the server's own end", async () => {
      expect(await run(token("Three"))).toMatchObject({ state: "done", answer: "Three", cutShort: "stopped", cutOff: true });
      // What the server said went wrong is not a broken connection.
      expect(await run(token("Three"), { type: "error", message: "boom" })).toMatchObject({ state: "error", cutShort: null, cutOff: false });
    });

    it("says so when the person pressed Stop, at once and for good", async () => {
      const finish = gated("Three", done("Three weeks."));
      const { result } = renderHook(() => useStreamingAsk());
      await act(async () => { void result.current.start({ query: "q" }); });
      act(() => result.current.cancel());
      expect(result.current).toMatchObject({ state: "done", answer: "Three", cutShort: "stopped", cutOff: false });
      await finish();
      expect(result.current).toMatchObject({ state: "done", answer: "Three", cutShort: "stopped", cutOff: false });
    });

    it("does not call a finished answer stopped, whatever is pressed after its end", async () => {
      const { result } = renderHook(() => useStreamingAsk());
      let close: () => void = () => {};
      mocks.streamAsk.mockImplementationOnce(async function* () {
        yield done("Three weeks.");
        await new Promise<void>((resolve) => { close = resolve; }); // the connection is still open
      });
      await act(async () => { void result.current.start({ query: "q" }); });
      act(() => result.current.cancel());
      expect(result.current).toMatchObject({ state: "done", cutShort: null });
      await act(async () => { close(); });
    });

    it("keeps the end of a stopped answer away from the next one", async () => {
      const first = gated("One", done("One."));
      const second = gated("Two", done("Two."));
      const { result } = renderHook(() => useStreamingAsk());
      await act(async () => { void result.current.start({ query: "one" }); });
      await act(async () => { void result.current.start({ query: "two" }); });
      await first();
      expect(result.current).toMatchObject({ state: "streaming", answer: "Two", cutShort: null });
      act(() => result.current.cancel()); // Stop still reaches the one on screen
      expect(result.current).toMatchObject({ state: "done", answer: "Two", cutShort: "stopped" });
      await second();
      expect(result.current.answer).toBe("Two");
      act(() => result.current.reset());
      expect(result.current.cutShort).toBeNull();
    });
  });

  it("reset clears all state back to idle defaults", async () => {
    mocks.streamAsk.mockReturnValue(
      scriptedEvents([
        { type: "token", token: "x" },
        {
          type: "done",
          answer: "x",
          metrics: {
            retrieval_time_ms: 1,
            generation_time_ms: 1,
            total_time_ms: 2,
            num_context_docs: 0,
          },
          request_id: "1",
        },
      ])
    );
    const { result } = renderHook(() => useStreamingAsk());
    await act(async () => {
      await result.current.start({ query: "q" });
    });
    expect(result.current.answer).toBe("x");

    act(() => {
      result.current.reset();
    });

    expect(result.current.state).toBe("idle");
    expect(result.current.answer).toBe("");
    expect(result.current.metrics).toBeNull();
  });
});
