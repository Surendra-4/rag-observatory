"use client";

import { useLabRoom } from "./room";
import { useStressIsOn } from "./stressRuns";

/** Why a build or a benchmark has not begun: the lab does one thing at a time over the whole tab. Null if nothing is known to be in its way. */
export function useWaiting(mine: "build" | "benchmark"): string | null {
  const { building, projection } = useLabRoom();
  const stressIsOn = useStressIsOn();
  if (mine === "benchmark" && building) return "Waiting until the new index is built";
  if (stressIsOn) return "Waiting for the stress test";
  if (!projection) return "Waiting until the map is drawn";
  return mine === "build" ? "Waiting for the benchmark" : null;
}
