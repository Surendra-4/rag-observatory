import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { formatDollars, Spent } from "@/components/ask/Spent";
import type { AskMetrics, Spent as WhatItTook } from "@/lib/api";
import { useStreamingAsk } from "@/lib/hooks/useStreamingAsk";
import { setWindow } from "../setup/window";

const metrics: AskMetrics = { retrieval_time_ms: 50, generation_time_ms: 1250, total_time_ms: 1300, num_context_docs: 5 };

/** The example of the design (ARCH 2.2). */
const spent: WhatItTook = {
  calls: [{ for: "answer", model: "openai/gpt-oss-120b", read: 812, wrote: 143 }],
  read: 812, wrote: 143, cost: { usd: 0.00037, prices_of: "2026-12-25" },
  stages: [{ stage: "searching", ms: 50 }, { stage: "writing", ms: 1250 }], left_today: 63, under_way: 0,
};

const shown = (more: Partial<WhatItTook> = {}) => {
  const { container } = render(<Spent spent={{ ...spent, ...more }} metrics={metrics} />);
  return container;
};
const opened = (more: Partial<WhatItTook> = {}) => {
  shown(more);
  fireEvent.click(screen.getByRole("button"));
  return screen.getByRole("dialog", { name: "What this answer took" });
};

beforeAll(() => setWindow(1440));

describe("what an answer took", () => {
  it("is one line", () => {
    // How many passages there were is told with the steps, and not a second time here.
    expect(shown()).toHaveTextContent(/^1\.3 s · 955 tokens · about \$0\.0004$/);
    expect(screen.getByRole("button", { name: "1.3 s, 955 tokens, about $0.0004: what this answer took" })).toHaveAttribute("aria-expanded", "false");
  });

  it("opens to the time by stage, the tokens of each call, and the day of the price", () => {
    const panel = opened({
      calls: [{ for: "follow_up", model: "openai/gpt-oss-120b", read: 200, wrote: 30 }, ...spent.calls], read: 1012, wrote: 173,
      stages: [{ stage: "searching", ms: 50 }, { stage: "waiting", ms: 12_000 }, { stage: "writing", ms: 1250 }],
    });
    expect(panel).toHaveTextContent("Finding the passages50 msWaiting for its turn12 sWriting the answer1.3 sIn all1.3 s");
    expect(panel).toHaveTextContent("Restating the question200 read, 30 writtenWriting the answer812 read, 143 written");
    expect(panel).toHaveTextContent("About $0.0004 at the list prices of 25 December 2026, or less.");
    expect(panel).toHaveTextContent("You have 63 calls to the chat model left today.");
  });

  it("closes with Escape, and the button has the focus again", () => {
    opened();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button")).toHaveFocus();
  });

  it("says that no price is known, and names none", () => {
    const panel = opened({ cost: null, calls: [{ for: "answer", model: "tinyllama", read: 812, wrote: 143 }] });
    expect(panel).toHaveTextContent("No price known for tinyllama.");
    expect(document.body.textContent).not.toContain("$");
  });

  it("says of a call that was not waited for that it is in no number", () => {
    const panel = opened({ cost: null, under_way: 1 });
    expect(panel).toHaveTextContent("One call was still under way. It counts, and what it takes is in none of these numbers.");
    expect(panel).toHaveTextContent("Not known, because of what was still under way.");
    expect(panel).not.toHaveTextContent("No price known");
  });

  it("leaves out what the server does not tell", () => {
    const panel = opened({ calls: [], read: 0, wrote: 0, cost: null, left_today: null });
    expect(screen.getByRole("button")).toHaveTextContent(/^1\.3 s$/);
    expect(panel).not.toHaveTextContent(/token|price|today/i);
  });

  it("does not take a call without a count for one of nothing", () => {
    expect(opened({ calls: [{ for: "answer", model: null, read: 0, wrote: 0 }], read: 0, wrote: 0, cost: null })).toHaveTextContent("Writing the answernot counted");
  });

  it("writes small amounts so that they can be told apart", () => {
    expect([0.000001, 0.00037, 0.0123, 1.2].map(formatDollars)).toEqual(["less than $0.0001", "$0.0004", "$0.012", "$1.20"]);
  });
});

describe("the answer as it streams", () => {
  afterEach(() => vi.unstubAllGlobals());

  const ask = async (done: object) => {
    const events = `event: token\ndata: {"token":"Yes."}\n\nevent: done\ndata: ${JSON.stringify({ request_id: "r", answer: "Yes.", metrics, ...done })}\n\n`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(events, { headers: { "Content-Type": "text/event-stream" } })));
    const { result } = renderHook(() => useStreamingAsk());
    await act(() => result.current.start({ query: "?" }));
    return result;
  };

  it("keeps what the server says it took, until the next question", async () => {
    const result = await ask({ spent });
    expect(result.current.spent).toEqual(spent);
    act(() => result.current.reset());
    expect(result.current.spent).toBeNull();
  });

  it("has nothing where the server says nothing, as today", async () => {
    expect((await ask({})).current.spent).toBeNull();
  });
});
