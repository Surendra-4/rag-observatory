import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { usePolling } from "@/lib/hooks/usePolling";
import { held } from "./studyServer";

/** Every request made: for how many, and its answer, which comes when the test gives it. */
let asked: Array<{ limit: number; signal: AbortSignal; give: (answer: string | Error) => void }>;

beforeEach(() => {
  asked = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const poll = (start: number) => renderHook(({ limit }) => usePolling(async (signal) => {
  const { promise, give } = held<string | Error>();
  asked.push({ limit, signal, give });
  const answer = await promise;
  if (answer instanceof Error) throw answer;
  return answer;
}, 5000, true, limit), { initialProps: { limit: start } });

const limits = () => asked.map(({ limit }) => limit);
const answer = (i: number, given: string | Error) => act(async () => asked[i].give(given));
const wait = () => act(async () => { vi.advanceTimersByTime(5000); });

describe("usePolling", () => {
  it("asks at once, and then again and again", async () => {
    const { result, rerender } = poll(20);
    expect(limits()).toEqual([20]);
    await answer(0, "twenty");
    expect(result.current).toMatchObject({ data: "twenty", error: null });
    rerender({ limit: 20 }); // with a new function, but for the same request
    expect(limits()).toEqual([20]);
    await wait();
    expect(limits()).toEqual([20, 20]);
    expect(result.current.data).toBe("twenty");
  });

  it("asks at once when its request changes, and keeps nothing of the one before", async () => {
    const { result, rerender } = poll(20);
    await answer(0, "twenty");
    await wait();

    rerender({ limit: 50 });
    expect(limits()).toEqual([20, 20, 50]);
    expect(result.current).toEqual({ data: null, error: null });
    expect(asked[1].signal.aborted).toBe(true);
    await answer(1, "twenty, late");
    expect(result.current.data).toBeNull();
    await answer(2, "fifty");
    expect(result.current.data).toBe("fifty");
    await wait();
    expect(limits()).toEqual([20, 20, 50, 50]);
  });

  it("does not say of a request that the one before it failed", async () => {
    const { result, rerender } = poll(20);
    await answer(0, new ApiError({ status: 503, code: "service_unavailable", message: "Starting." }));
    expect(result.current.error).toMatchObject({ status: 503 });
    rerender({ limit: 50 });
    expect(result.current.error).toBeNull();
  });
});
