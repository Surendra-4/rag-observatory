import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLatest } from "@/lib/hooks/useLatest";
import { held } from "./studyServer";

/** Every question asked, in order, with the way to answer it. */
let asked: Array<ReturnType<typeof held<string>> & { key: string; signal: AbortSignal }>;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
});
afterEach(() => vi.useRealTimers());

const open = (first: string | null, waitMs?: number) => renderHook(({ key }) => useLatest(key === null ? null : {
  key,
  ask: (signal) => {
    const answer = held<string>();
    asked.push({ ...answer, key, signal });
    return answer.promise;
  },
}, waitMs), { initialProps: { key: first } });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const answer = (i: number, value: string | Promise<string>) => act(async () => asked[i].give(value as string));

describe("useLatest", () => {
  it("asks nothing for null, keeps what it has meanwhile, and does not ask the same again", async () => {
    const { result, rerender } = open(null);
    await pass(1000);
    expect(asked).toHaveLength(0);
    expect(result.current).toMatchObject({ answer: null, last: null, loading: false, error: null });

    rerender({ key: "a" });
    expect(result.current.loading).toBe(true);
    await pass(0);
    await answer(0, "A");
    expect(result.current).toMatchObject({ answer: "A", last: "A", loading: false });
    rerender({ key: null });
    rerender({ key: "a" });
    await pass(1000);
    expect(asked).toHaveLength(1);
    expect(result.current).toMatchObject({ answer: "A", loading: false });
  });

  it("waits until what is asked has stayed the same for a while", async () => {
    const { rerender } = open("p", 300);
    await pass(299);
    rerender({ key: "pe" });
    await pass(299);
    expect(asked).toHaveLength(0);
    await pass(1);
    expect(asked.map(({ key }) => key)).toEqual(["pe"]);
  });

  it("cancels the request before, and never takes its answer for the one that is asked for now", async () => {
    const { result, rerender } = open("a");
    await pass(0);
    await answer(0, "A");
    rerender({ key: "b" });
    await pass(0);
    expect(result.current).toMatchObject({ answer: null, last: "A", loading: true });
    rerender({ key: "c" });
    await pass(0);
    expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, true, false]);

    await answer(1, "B, too late");
    expect(result.current).toMatchObject({ answer: null, last: "A", loading: true });
    await answer(2, "C");
    expect(result.current).toMatchObject({ answer: "C", last: "C", loading: false });
  });

  it("says why it failed, keeps the last answer, and asks once more when told to", async () => {
    const { result, rerender } = open("a");
    await pass(0);
    await answer(0, "A");
    rerender({ key: "b" });
    await pass(0);
    await answer(1, Promise.reject(new Error("The server is starting.")));
    expect(result.current).toMatchObject({ answer: null, last: "A", loading: false, error: { message: "The server is starting." } });
    await pass(1000);
    expect(asked).toHaveLength(2);

    act(() => result.current.retry());
    expect(result.current).toMatchObject({ loading: true, error: null });
    await pass(0);
    await answer(2, "B");
    expect(result.current).toMatchObject({ answer: "B", error: null });
  });

  it("does not say of one request that another failed", async () => {
    const { result, rerender } = open("a");
    await pass(0);
    await answer(0, Promise.reject(new Error("The server is starting.")));
    rerender({ key: "b" });
    expect(result.current).toMatchObject({ loading: true, error: null });
  });

  it("cancels when its page is left", async () => {
    const { unmount } = open("a");
    await pass(0);
    unmount();
    expect(asked[0].signal.aborted).toBe(true);
  });
});
