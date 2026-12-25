import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Benchmark } from "@/components/indexes/lab/Benchmark";
import { TryQuestion } from "@/components/indexes/lab/TryQuestion";
import { setToken } from "@/lib/auth/token";
import { count } from "@/lib/usage";
import { refusedForNow } from "../../unit/studyServer";
import { build, InRoom, now, ready, someoneNew, type Server, type Who } from "./measure/person";

const who = vi.hoisted((): Who => ({ id: "", library: [], conversations: [] }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: who.id } }) }));
vi.mock("@/lib/ask/AskContext", () => ({ useAsk: () => who }));
vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), count: vi.fn() }));

let server: Server;
beforeEach(() => {
  vi.mocked(count).mockClear();
  server = someoneNew(who, 120);
});
afterEach(() => {
  cleanup(); // before signing out, which empties the room
  setToken(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const counted = () => vi.mocked(count).mock.calls;

it("counts an index that was built, by its kind, and not the exact scan that is always there", async () => {
  render(<InRoom />);
  await ready();
  expect(counted()).toEqual([]);
  const { buildMs } = await build({ kind: "ivf" });
  expect(counted()).toEqual([["index_built", { kind: "ivf", n: 120, ms: buildMs }]]);
});

it("counts a question that was tried by the index it was tried in, without its words, and none that was refused", async () => {
  const ask = async (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Your question" }), { target: { value: text } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Search" })); });
  };
  render(<InRoom><TryQuestion /></InRoom>);
  await ready();
  await ask("Who pays for repairs?");
  await waitFor(() => expect(counted()).toEqual([["question_tried", { kind: "flat" }]]));
  await build({ kind: "hnsw" });
  await ask("What is a lease?");
  await waitFor(() => expect(counted().at(-1)).toEqual(["question_tried", { kind: "hnsw" }]));
  const before = counted().length;
  server.onEmbed = () => refusedForNow();
  await ask("Is a cat allowed?");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(counted()).toHaveLength(before);
});

it("counts a benchmark by how many indexes it measured", async () => {
  render(<InRoom><Benchmark /></InRoom>);
  await ready();
  await build({ kind: "ivf" });
  vi.mocked(count).mockClear();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Benchmark" })); });
  await waitFor(() => expect(counted()).toEqual([["benchmark_run", { n: 2 }]]));
  expect(now.room.exact!.benchmark).not.toBeNull();
});
