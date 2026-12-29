import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AFTER_FAILURE_MS, EVERY_MS, IDLE_MS, LATE_MS, useLive, type Days } from "@/components/admin/useLive";
import type { AccountsQuery } from "@/lib/api/admin";
import { accountsOf, overviewOf } from "../setup/adminAnswers";
import { held } from "../unit/studyServer";

const FIRST: AccountsQuery = { offset: 0, limit: 50, sort: "last_active", order: "desc", q: "" };

/** Every request: which of the two, with what words, and whether it was given up. */
let asked: Array<{ route: string; query: URLSearchParams; find: string; signal: AbortSignal }>;
/** How the server behaves: answers, fails with that status, never answers, or answers when the test says so. */
let server: "answers" | "hangs" | "waits" | number;
let waiting: Array<() => void>;
let shown: DocumentVisibilityState;

beforeEach(() => {
  vi.useFakeTimers();
  [asked, waiting, server, shown] = [[], [], "answers", "visible"];
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => shown });
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const url = new URL(address);
    const route = url.pathname.replace("/api/v1/admin/", "");
    const signal = init.signal!;
    asked.push({ route, query: url.searchParams, find: decodeURIComponent((init.headers as Record<string, string>)["X-Find"] ?? ""), signal });
    const gone = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    gone.catch(() => {}); // a request that was answered is given up too, when another takes its place
    const behaves = server;
    if (behaves === "hangs") return gone;
    if (behaves === "waits") {
      const { promise, give } = held<void>();
      waiting.push(() => give());
      await Promise.race([promise, gone]);
    }
    const status = typeof behaves === "number" ? behaves : 200;
    const body = status !== 200 ? { message: "No." } : route === "overview" ? overviewOf(Number(url.searchParams.get("days"))) : accountsOf(url.searchParams);
    return { ok: status === 200, status, headers: new Headers(), json: async () => body };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

/** Time goes by with somebody at the page: a key at its start, so that the page never takes them for gone. */
const pass = (ms: number) => act(async () => { window.dispatchEvent(new Event("keydown")); await vi.advanceTimersByTimeAsync(ms); });
/** Time goes by with nobody at the page. */
const leftAlone = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const turn = (to: DocumentVisibilityState) => act(async () => {
  shown = to;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
});

async function mount(days: Days = 30, query = FIRST) {
  const view = renderHook((props: { days: Days; query: AccountsQuery }) => useLive(props.days, props.query), { initialProps: { days, query } });
  await pass(0);
  return view;
}

const routes = () => asked.map(({ route }) => route);
const BOTH = ["overview", "accounts"];

/** Nothing for all but the last millisecond of `ms`, and then another round. */
async function nextRoundAfter(ms: number) {
  const before = asked.length;
  await pass(ms - 1);
  expect(asked).toHaveLength(before);
  await pass(1);
  expect(routes().slice(before)).toEqual(BOTH);
}

describe("the page renews itself", () => {
  it("asks for both at once, and again every 30 seconds", async () => {
    const { result } = await mount();
    expect(routes()).toEqual(BOTH);
    expect(result.current.overview?.numbers.accounts.total).toBe(12);
    expect(result.current.accounts?.page.accounts).toHaveLength(3);
    await nextRoundAfter(EVERY_MS);
    await nextRoundAfter(EVERY_MS);
    expect(EVERY_MS).toBe(30_000);
  });

  it("asks nothing while the page is hidden, and at once when it is shown again", async () => {
    await mount();
    await turn("hidden");
    await pass(3_600_000);
    expect(asked).toHaveLength(2);
    await turn("visible");
    expect(routes().slice(2)).toEqual(BOTH);
    await nextRoundAfter(EVERY_MS);
  });

  it("asks nothing from a page that was opened out of sight until it is shown", async () => {
    shown = "hidden";
    await mount();
    await pass(3_600_000);
    expect(asked).toEqual([]);
    await turn("visible");
    expect(routes()).toEqual(BOTH);
  });

  it("waits longer after each failure, 30 s, 60 s, 2 min and then every 5 min, and 30 s again once it works", async () => {
    server = 500;
    const { result } = await mount();
    expect(AFTER_FAILURE_MS).toEqual([30_000, 60_000, 120_000, 300_000]);
    for (const wait of [30_000, 60_000, 120_000, 300_000, 300_000]) await nextRoundAfter(wait);
    expect(result.current.problems.overview).toMatchObject({ message: "No." });
    server = "answers";
    await nextRoundAfter(300_000);
    expect(result.current.problems).toEqual({ overview: null, accounts: null });
    await nextRoundAfter(EVERY_MS);
  });

  it("keeps the numbers that came, and says that the latest try got nothing", async () => {
    const { result } = await mount();
    const first = result.current.overview!;
    server = 502;
    await pass(EVERY_MS);
    expect(result.current.overview).toBe(first);
    expect(result.current.problems.overview).not.toBeNull();
    expect(result.current.refused).toBe(false);
  });

  it("asks at once when somebody presses the button, and the waits are short again", async () => {
    server = 500;
    const { result } = await mount();
    for (const wait of [30_000, 60_000, 120_000]) await nextRoundAfter(wait);
    await act(async () => { result.current.renewNow(); await vi.advanceTimersByTimeAsync(0); });
    expect(asked).toHaveLength(10);
    await nextRoundAfter(30_000);
  });

  it("shows the button at work until that try is over", async () => {
    server = "waits";
    const { result } = await mount();
    await act(async () => { result.current.renewNow(); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.renewing).toBe(true);
    await act(async () => { waiting.forEach((answer) => answer()); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.renewing).toBe(false);
  });

  it("asks at once for what was changed, only that, and leaves the rounds as they are", async () => {
    const view = await mount();
    await pass(10_000);
    view.rerender({ days: 7, query: FIRST });
    await pass(0);
    expect(routes().slice(2)).toEqual(["overview"]);
    expect(asked[2].query.get("days")).toBe("7");
    expect(view.result.current.overview).toMatchObject({ days: 7 });
    view.rerender({ days: 7, query: { ...FIRST, q: "ada" } });
    await pass(0);
    expect(routes().slice(3)).toEqual(["accounts"]);
    expect([asked[3].find, asked[3].query.has("q")]).toEqual(["ada", false]);
    await nextRoundAfter(EVERY_MS - 10_000);
    expect([asked[4].query.get("days"), asked[5].find]).toEqual(["7", "ada"]);
  });

  it("goes back to the usual waits as soon as a changed request is answered", async () => {
    server = 500;
    const view = await mount();
    for (const wait of [30_000, 60_000, 120_000]) await nextRoundAfter(wait);
    server = "answers";
    view.rerender({ days: 90, query: FIRST });
    await pass(0);
    await nextRoundAfter(EVERY_MS);
  });

  it("gives up a request that hangs after a minute, and tries again", async () => {
    server = "hangs";
    const { result } = await mount();
    await pass(LATE_MS - 1);
    expect(result.current.problems.overview).toBeNull();
    await pass(1);
    expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, true]);
    expect(result.current.problems.overview).toMatchObject({ message: "The server took too long to answer." });
    await nextRoundAfter(30_000);
  });

  it("keeps to one round of waits when it is asked again while a round is under way", async () => {
    server = "waits";
    await mount();
    await turn("hidden");
    await turn("visible");
    expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, true, false, false]);
    server = "answers";
    await act(async () => { waiting.forEach((answer) => answer()); await vi.advanceTimersByTimeAsync(0); });
    await nextRoundAfter(EVERY_MS);
    await nextRoundAfter(EVERY_MS);
  });

  it.each([401, 403, 404])("asks no more once the server says no with %d, not even when shown again or asked by hand", async (status) => {
    server = status;
    const { result } = await mount();
    expect(result.current.refused).toBe(true);
    const before = asked.length;
    await turn("hidden");
    await turn("visible");
    await act(async () => { result.current.renewNow(); await vi.advanceTimersByTimeAsync(0); });
    await pass(3_600_000);
    expect(asked).toHaveLength(before);
  });

  it("stops asking when nobody has touched the page for 10 minutes, and asks at once when somebody does", async () => {
    expect(IDLE_MS).toBe(600_000);
    const { result } = await mount();
    await leftAlone(IDLE_MS - 1);
    expect([asked.length, result.current.paused]).toEqual([40, false]); // a round at the start and one every 30 seconds
    await leftAlone(1);
    expect([asked.length, result.current.paused]).toEqual([42, true]); // the round that was due, and no wait after it
    await leftAlone(3_600_000);
    expect(asked).toHaveLength(42);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { window.dispatchEvent(new Event("pointermove")); await vi.advanceTimersByTimeAsync(0); });
    expect([routes().slice(42), result.current.paused]).toEqual([BOTH, false]);
    await nextRoundAfter(EVERY_MS);
  });

  it("takes a return to the tab, or a press on the button, for somebody being there", async () => {
    const { result } = await mount();
    await leftAlone(IDLE_MS);
    expect(result.current.paused).toBe(true);
    await turn("hidden");
    await turn("visible");
    expect([routes().slice(42), result.current.paused]).toEqual([BOTH, false]);
    await leftAlone(IDLE_MS);
    expect(result.current.paused).toBe(true);
    const before = asked.length;
    await act(async () => { result.current.renewNow(); await vi.advanceTimersByTimeAsync(0); });
    expect([routes().slice(before), result.current.paused]).toEqual([BOTH, false]);
    await nextRoundAfter(EVERY_MS);
  });

  it("leaves nothing behind when the page goes", async () => {
    server = "hangs";
    const view = await mount();
    view.unmount();
    expect(asked.every(({ signal }) => signal.aborted)).toBe(true);
    await pass(3_600_000);
    await turn("hidden");
    await turn("visible");
    expect(asked).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
