import * as React from "react";
import { vi } from "vitest";
import { LabRoomContext, type LabRoomValue, type RoomIndex } from "@/components/indexes/lab/room";
import { ToastProvider } from "@/components/ui/Toast";
import type { LabPassage, PassageVectors } from "@/lib/api/lab";
import type { Benchmark } from "@/lib/lab/client";
import type { IndexKind } from "@/lib/lab/types";

const DIM = 384;
const FILES = ["Handbook.pdf", "Coffee notes.txt", "Tenancy agreement.docx"];

/** `count` passages of three files, in turn. */
export const threeFiles = (count: number): LabPassage[] => Array.from({ length: count }, (_, i) => ({
  chunk_id: `c${i}`, doc_id: `file-${i % 3}`, document_name: FILES[i % 3], chunk_index: Math.floor(i / 3), page_number: null, chars: 400, preview: `How passage ${i} begins.`,
}));

/** The same with their vectors: every number of passage 1 is 1, of passage 2 it is 2, and so on. */
export const passagesOf = (count: number): PassageVectors => ({
  model: "sentence-transformers/all-MiniLM-L6-v2",
  vectors: { data: Float32Array.from({ length: count * DIM }, (_, i) => Math.floor(i / DIM) + 1), dim: DIM, count },
  passages: threeFiles(count),
  leftOut: 0,
});

/** A map with the passages of each file in a corner of their own. */
export function mapOf(count: number): NonNullable<LabRoomValue["projection"]> {
  const corners = [[-0.8, 0.8], [0.8, 0.8], [0, -0.8]];
  const points = Float32Array.from({ length: count * 2 }, (_, i) => corners[(i >> 1) % 3][i % 2] + (i >> 1) / 100);
  return { points, axes: [new Float32Array(DIM), new Float32Array(DIM)], mean: new Float32Array(DIM), scale: 1, explained: [0.2, 0.106] };
}

const NAMES: Partial<Record<IndexKind, string>> = { flat: "Exact scan", ivf: "Clusters, 32 cells", hnsw: "Graph, 16 links", pq: "Compressed, 48 parts", ivfpq: "Clusters + compressed, 32 cells" };

export function indexOf(kind: IndexKind, more: Partial<RoomIndex> = {}): RoomIndex {
  return { id: kind, kind, name: NAMES[kind] ?? kind, seed: 1, params: {}, settings: {}, count: 1000, dim: DIM, bytes: 0, keepsVectors: true, buildMs: 57, benchmark: null, ...more };
}

export function benchmarkOf({ recall = 1, median = 1, compared = 120, settings = {} }: { recall?: number; median?: number; compared?: number; settings?: Record<string, number> } = {}): Benchmark {
  return {
    k: 10, settings, recall, recallPerQuestion: [recall], time: { mean: median, median, p95: median * 2, slowest: median * 3 }, questionsPerSecond: 1000 / median, compared, comparedShare: compared / 1000,
    timing: { clockStepMs: 0.1, blockMs: 1, rounds: 5, warmUpSearches: 1, timedSearches: 1, note: "Timed on this device." },
  };
}

/** A room that is ready, with 1,000 passages and nothing built. */
export function roomOf(more: Partial<LabRoomValue> = {}): LabRoomValue {
  return {
    status: "ready", error: null, retry: vi.fn(), data: passagesOf(1000), lab: null, projection: null, indexes: [], exact: indexOf("flat"), building: null,
    build: vi.fn(async () => null), stopBuild: vi.fn(), remove: vi.fn(), setBenchmark: vi.fn(), shown: { question: null, indexId: null }, show: vi.fn(), ...more,
  };
}

/** A section in a made-up room. */
export const InRoom = ({ room, children }: { room: LabRoomValue; children: React.ReactNode }) => (
  <ToastProvider><LabRoomContext.Provider value={room}>{children}</LabRoomContext.Provider></ToastProvider>
);
