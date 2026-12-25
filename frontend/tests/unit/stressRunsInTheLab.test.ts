import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { CHOICES, startingSettings } from "@/components/indexes/lab/stress";
import { useStressRuns, type Ending } from "@/components/indexes/lab/stressRuns";

// Everywhere else the stress test has a stand-in for the lab. This is the one time that the two meet.
test("a stress test comes to its end in the lab itself, with every index built and measured", async () => {
  const size = { count: 300, dim: 16 }; // small enough to be over in a moment
  const { result } = renderHook(() => useStressRuns());
  let ending: Ending | null = null;
  await act(async () => { ending = await result.current.start(size, CHOICES.map((kind) => ({ kind, settings: startingSettings(kind, size) }))); });

  const [run] = result.current.runs;
  expect([ending, run.error]).toEqual(["finished", null]);
  expect(run.steps.map(({ kind, status, error }) => [kind, status, error])).toEqual(["flat", ...CHOICES].map((kind) => [kind, "done", null]));
  expect(run.steps[0].benchmark).toMatchObject({ k: 10, recall: 1, compared: 300 });
  for (const { kind, benchmark, index } of run.steps) {
    expect(benchmark!.recallPerQuestion).toHaveLength(50);
    expect(benchmark!.recall, kind).toBeGreaterThan(0.6);
    expect(benchmark!.time.median, kind).toBeGreaterThan(0);
    expect(index, kind).toMatchObject(size);
  }
});
