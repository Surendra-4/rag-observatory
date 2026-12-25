import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGrowth, useSeen } from "@/components/lab/map/hooks";

let calm: boolean;
beforeEach(() => {
  calm = false;
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: calm && query === "(prefers-reduced-motion: reduce)" }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("the lines of an index that is switched on", () => {
  const lines = () => renderHook(({ shape }) => useGrowth(shape), { initialProps: { shape: "files" } });

  it("grow in over half a second, but are there from the start on a map that opens with them", () => {
    const { result, rerender } = lines();
    expect(result.current).toBe(1);
    rerender({ shape: "ivf" });
    expect(result.current).toBe(0);
    pass(200);
    const half = result.current;
    expect(half).toBeGreaterThan(0.3);
    expect(half).toBeLessThan(1);
    pass(100);
    expect(result.current).toBeGreaterThan(half);
    pass(400);
    expect(result.current).toBe(1);
  });

  it("start over when another index is switched on before they are whole", () => {
    const { result, rerender } = lines();
    rerender({ shape: "ivf" });
    pass(200);
    rerender({ shape: "hnsw" });
    expect(result.current).toBe(0);
    pass(700);
    expect(result.current).toBe(1);
  });

  it("are whole at once for someone who asked for less motion", () => {
    calm = true;
    const { result, rerender } = lines();
    rerender({ shape: "ivf" });
    expect(result.current).toBe(1);
  });
});

describe("whether the map has been seen", () => {
  type Watch = { look: (entries: Array<{ isIntersecting: boolean }>) => void; share: number; watched: Element[] };
  let watches: Watch[];
  beforeEach(() => {
    watches = [];
    vi.stubGlobal("IntersectionObserver", class {
      own: Watch;
      constructor(look: Watch["look"], { threshold }: { threshold: number }) { this.own = { look, share: threshold, watched: [] }; watches.push(this.own); }
      observe(element: Element) { this.own.watched.push(element); }
      disconnect() { this.own.watched = []; }
    });
  });
  const map = () => {
    const ref = { current: document.createElement("div") };
    return { element: ref.current, ...renderHook(() => useSeen(ref)) };
  };

  it("is known once a good part of it is on the screen, and is not asked again", () => {
    const { element, result } = map();
    const [watch] = watches;
    expect(watch.watched).toEqual([element]);
    expect(watch.share).toBeGreaterThan(0.2);
    act(() => watch.look([{ isIntersecting: false }]));
    expect(result.current).toBe(false);
    act(() => watch.look([{ isIntersecting: true }]));
    expect(result.current).toBe(true);
    expect(watch.watched).toEqual([]);
  });

  it("does not matter to someone who asked for less motion, for whom nothing waits", () => {
    calm = true;
    expect(map().result.current).toBe(true);
    expect(watches).toEqual([]);
  });
});
