import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LabRoomValue } from "@/components/indexes/lab/room";
import { useWaiting } from "@/components/indexes/lab/useWaiting";
import { InRoom, mapOf, roomOf } from "./madeUp";

const stress = vi.hoisted(() => ({ on: false }));
vi.mock("@/components/indexes/lab/stressRuns", () => ({ useStressIsOn: () => stress.on }));
afterEach(() => { stress.on = false; });

const projection = mapOf(3);
const building = { kind: "hnsw", progress: 0, turn: true } as const;

it.each<[mine: "build" | "benchmark", room: Partial<LabRoomValue>, stressIsOn: boolean, why: string | null]>([
  ["build", { projection, building }, true, "Waiting for the stress test"],
  ["build", { projection: null, building }, false, "Waiting until the map is drawn"],
  ["build", { projection, building }, false, "Waiting for the benchmark"],
  ["benchmark", { projection, building }, true, "Waiting until the new index is built"],
  ["benchmark", { projection: null }, true, "Waiting for the stress test"],
  ["benchmark", { projection: null }, false, "Waiting until the map is drawn"],
  ["benchmark", { projection }, false, null],
])("a %s says what goes before it", (mine, room, stressIsOn, why) => {
  stress.on = stressIsOn;
  const { result } = renderHook(() => useWaiting(mine), { wrapper: ({ children }) => <InRoom room={roomOf(room)}>{children}</InRoom> });
  expect(result.current).toBe(why);
});
