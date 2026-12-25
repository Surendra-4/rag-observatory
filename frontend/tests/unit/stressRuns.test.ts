import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { groupsIn } from "@/components/indexes/lab/stress";
import { useStressIsOn, useStressRuns } from "@/components/indexes/lab/stressRuns";
import { setToken } from "@/lib/auth/token";
import type { Lab } from "@/lib/lab/client";
import { HeldLab } from "../components/indexes/heldLab";
import { signInAs } from "../setup/accountServer";

const lab = vi.hoisted(() => ({ make: null as (() => Lab) | null }));
vi.mock("@/lib/lab/client", () => ({ createLab: () => lab.make!() }));

const SIZE = { count: 20_000, dim: 384 };
const IVF = { kind: "ivf", settings: { nlist: 141, nprobe: 12 } } as const;
const HNSW = { kind: "hnsw", settings: { M: 16, efConstruction: 200, efSearch: 64 } } as const;

let labs: HeldLab[];

/** The store as a page sees it. */
function openTab() {
  const { result } = renderHook(() => ({ ...useStressRuns(), isOn: useStressIsOn() }));
  const begin = (...choices: Parameters<typeof result.current.start>[1][number][]) => {
    let ending!: ReturnType<typeof result.current.start>;
    act(() => { ending = result.current.start(SIZE, choices); });
    return ending;
  };
  return {
    begin,
    stop: (...why: Parameters<typeof result.current.stop>) => act(async () => { result.current.stop(...why); }),
    isOn: () => result.current.isOn,
    runs: () => result.current.runs,
    run: () => result.current.runs[0],
    step: (at: number) => result.current.runs[0].steps[at],
  };
}

beforeEach(() => {
  labs = [];
  lab.make = () => {
    labs.push(new HeldLab());
    return labs[labs.length - 1];
  };
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => setToken(null)); // which leaves nothing of any test
});

describe("a stress test", () => {
  test("builds one index at a time, the exact scan first, and lets each go before the next is built", async () => {
    const tab = openTab();
    const ending = tab.begin(IVF, HNSW);
    await labs[0].finishAll();
    expect(labs[0].did).toEqual([
      "make 20000", "truth",
      "build flat", "measure flat", "drop flat",
      "build ivf", "measure ivf", "drop ivf",
      "build hnsw", "measure hnsw", "drop hnsw",
      "close",
    ]);
    expect(await ending).toBe("finished");
    expect(tab.run().ending).toBe("finished");
    expect(tab.run().steps.map(({ kind, status }) => [kind, status])).toEqual([["flat", "done"], ["ivf", "done"], ["hnsw", "done"]]);
    expect(tab.step(1).benchmark?.recall).toBe(0.974);
  });

  test("makes the same vectors every time, and measures every index with the same questions", async () => {
    const tab = openTab();
    void tab.begin(IVF);
    await labs[0].finishAll();
    expect(labs[0].madeUp).toEqual({ ...SIZE, clusters: groupsIn(SIZE), seed: 1, questions: 50 });
    expect(labs[0].builds).toEqual([{ kind: "flat", params: {} }, { kind: "ivf", params: IVF.settings }]);
    const [first, second] = labs[0].benchmarks;
    expect(first).toEqual({ questions: { count: 50, dim: 384, data: new Float32Array(0) }, truth: [[{ id: 7, score: 0.9 }]], k: 10 });
    expect(second.questions).toBe(first.questions);
    expect(second.truth).toBe(first.truth);
  });

  test("runs once, however often it is started", async () => {
    const tab = openTab();
    void tab.begin(IVF);
    expect(await tab.begin(HNSW)).toBeNull();
    expect(labs).toHaveLength(1);
    expect(tab.runs()).toHaveLength(1);
  });

  test("keeps the tests of this tab, the newest first", async () => {
    const tab = openTab();
    void tab.begin(IVF);
    await labs[0].finishAll();
    void tab.begin(HNSW);
    expect(labs).toHaveLength(2);
    expect(tab.runs().map(({ steps }) => steps[1].kind)).toEqual(["hnsw", "ivf"]);
    await labs[1].finishAll();
    expect(tab.runs().map(({ ending }) => ending)).toEqual(["finished", "finished"]);
  });

  test("shows how far the step at hand is", async () => {
    const tab = openTab();
    void tab.begin(IVF);
    expect(tab.run().madeMs).toBeNull();
    expect(tab.step(0).status).toBe("waiting");
    await labs[0].finish(2);
    expect(tab.run().madeMs).toBeGreaterThanOrEqual(0);
    expect(tab.step(0)).toMatchObject({ status: "running", doing: "starting" });
    await labs[0].finish(2);
    await labs[0].progress(0);
    expect(tab.step(1)).toMatchObject({ status: "running", doing: "building", progress: 0 });
    await labs[0].progress(0.437);
    expect(tab.step(1)).toMatchObject({ doing: "building", progress: 43 });
    await labs[0].finish();
    expect(tab.step(1).index?.buildMs).toBe(6100);
    await labs[0].progress(0.5);
    expect(tab.step(1)).toMatchObject({ doing: "measuring", progress: 50 });
  });
});

test("others can tell whether one goes on", async () => {
  const tab = openTab();
  expect(tab.isOn()).toBe(false);
  void tab.begin(IVF);
  expect(tab.isOn()).toBe(true);
  await labs[0].finishAll();
  expect(tab.isOn()).toBe(false);
});

describe("the person at the browser", () => {
  test("finds nothing of what someone else tried before them, and nothing goes on for that one", async () => {
    signInAs("first");
    const tab = openTab();
    void tab.begin(IVF);
    await labs[0].finishAll();
    const ending = tab.begin(HNSW);
    await labs[1].finish(3);
    await act(async () => signInAs("second"));
    expect(labs[1].did).toContain("close");
    await ending;
    expect(tab.runs()).toEqual([]);
    expect(tab.isOn()).toBe(false);
  });

  test("keeps their own when their sign-in is renewed", async () => {
    signInAs("first");
    const tab = openTab();
    void tab.begin(IVF);
    await act(async () => signInAs("first"));
    await labs[0].finishAll();
    expect(tab.run().ending).toBe("finished");
  });
});

describe("a stopped stress test", () => {
  test("keeps what was measured, and says where it was", async () => {
    const tab = openTab();
    const ending = tab.begin(IVF, HNSW);
    await labs[0].finish(4);
    await labs[0].progress(0.61);
    await tab.stop();
    expect(await ending).toBe("stopped");
    expect(tab.step(0)).toMatchObject({ status: "done" });
    expect(tab.step(1)).toMatchObject({ status: "skipped", doing: "building", progress: 61 });
    expect(tab.step(2)).toMatchObject({ status: "skipped", doing: null });
    expect(labs[0].did.at(-1)).toBe("close");
  });

  test("says why it ended", async () => {
    const tab = openTab();
    void tab.begin(IVF);
    await tab.stop("left");
    expect(tab.run().ending).toBe("left");
    void tab.begin(IVF);
    await tab.stop("hidden");
    expect(tab.run().ending).toBe("hidden");
  });

  test("can be started again, and stopping none does nothing", async () => {
    const tab = openTab();
    await tab.stop();
    expect(tab.runs()).toEqual([]);
    void tab.begin(IVF);
    await tab.stop();
    await tab.stop("left");
    expect(tab.run().ending).toBe("stopped");
    void tab.begin(IVF);
    expect(tab.run().ending).toBeNull();
  });
});

describe("when something goes wrong", () => {
  test("an index that cannot be built does not take the others with it", async () => {
    const tab = openTab();
    const ending = tab.begin(IVF, HNSW);
    await labs[0].finish(4);
    await labs[0].fail("This device does not have enough memory for that.");
    expect(tab.step(1)).toMatchObject({ status: "failed", error: "This device does not have enough memory for that." });
    await labs[0].finishAll();
    expect(tab.step(2).status).toBe("done");
    expect(await ending).toBe("finished");
    expect(tab.step(1).status).toBe("failed");
  });

  test("an index that cannot be measured is let go as well", async () => {
    const tab = openTab();
    void tab.begin(IVF);
    await labs[0].finish(5);
    await labs[0].fail("It went wrong.");
    expect(labs[0].did).toContain("drop ivf");
    expect(tab.step(1)).toMatchObject({ status: "failed", benchmark: null });
  });

  test("without vectors there is no test", async () => {
    const tab = openTab();
    const ending = tab.begin(IVF);
    await labs[0].fail("There is no room for them.");
    expect(await ending).toBe("failed");
    expect(tab.run()).toMatchObject({ ending: "failed", error: "There is no room for them.", madeMs: null });
    expect(tab.run().steps.map(({ status }) => status)).toEqual(["skipped", "skipped"]);
    expect(labs[0].did.at(-1)).toBe("close");
  });
});

describe("waiting", () => {
  test("vectors that have to wait for their turn say so, and the wait does not count as time to make them", async () => {
    const tab = openTab();
    vi.useFakeTimers();
    void tab.begin(IVF);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(tab.run().waits).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(8900));
    expect(tab.run().waits).toBe(true);
    await labs[0].progress(0);
    expect(tab.run().waits).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(300));
    await labs[0].finish(2);
    expect(tab.run().madeMs).toBeCloseTo(300, 0);
  });

  test("a build that has to wait for another one in this tab says so, but not at once", async () => {
    const tab = openTab();
    vi.useFakeTimers();
    void tab.begin(IVF);
    await labs[0].finish(4);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(tab.step(1).doing).toBe("starting");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(tab.step(1).doing).toBe("waiting");
    await labs[0].progress(0);
    expect(tab.step(1).doing).toBe("building");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(tab.step(1).doing).toBe("building");
  });

  test("a build whose turn comes at once is never said to wait", async () => {
    const tab = openTab();
    vi.useFakeTimers();
    void tab.begin(IVF);
    await labs[0].finish(4);
    await labs[0].progress(0);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(tab.step(1).doing).toBe("building");
  });

  test("how long the rest takes follows from how it went so far, once that says something", async () => {
    const tab = openTab();
    vi.useFakeTimers();
    void tab.begin(IVF);
    await labs[0].finish(4);
    await labs[0].progress(0);
    await act(() => vi.advanceTimersByTimeAsync(1500));
    await labs[0].progress(0.1);
    expect(tab.step(1).left).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(3500));
    await labs[0].progress(0.25);
    expect(tab.step(1).left).toBeCloseTo(15_000, -2);
  });
});
