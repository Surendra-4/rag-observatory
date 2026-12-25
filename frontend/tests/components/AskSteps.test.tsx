import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AskProvider, useAsk } from "@/lib/ask/AskContext";
import { answerStep, promptStep, searchSteps, standInForFetch, type Sent } from "../unit/studyServer";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "asha", is_admin: false } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));

/** Sends the next events of the answer that is being written; without any, ends it. */
let say: (...events: Array<[string, object]>) => Promise<void>;
let sent: Sent[];

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  sent = standInForFetch((s) => {
    if (s.path === "/api/v1/search") return { results: [], request_id: "r", steps: searchSteps };
    if (s.path === "/api/v1/documents") return { documents: [], total_documents: 0, total_chunks: 0, request_id: "r" };
    if (s.path !== "/api/v1/ask") return { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, request_id: "r" };
    return new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        say = (...events) => act(async () => {
          for (const [event, data] of events) stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          if (!events.length) stream.close();
        });
      },
    }));
  });
});

afterEach(() => vi.unstubAllGlobals());

const steps = (part: object): [string, object] => ["steps", { request_id: "r", steps: part }];
const done: [string, object] = ["done", { request_id: "r", answer: "Fish [1].", metrics: {} }];
const open = async () => {
  const { result } = renderHook(() => useAsk(), { wrapper: AskProvider });
  await act(async () => {}); // the list of files is in
  return result;
};
const bodies = (path: string) => sent.filter((s) => s.path === path).map((s) => s.body);

describe("how an answer was made", () => {
  it("comes with the answer, piece by piece, and is whole at its end", async () => {
    const ask = await open();
    await act(async () => ask.current.ask("What do penguins eat?"));
    expect(bodies("/api/v1/ask")).toMatchObject([{ query: "What do penguins eat?", stream: true, return_steps: true }]);
    expect(ask.current.answer.steps).toBeNull();
    await say(["sources", { request_id: "r", sources: [] }], steps(searchSteps));
    expect(ask.current.answer).toMatchObject({ state: "streaming", answer: "" });
    expect(ask.current.answer.steps).toEqual(searchSteps);
    await say(steps({ prompt: promptStep }), ["token", { token: "Fish [1]." }]);
    expect(ask.current.answer).toMatchObject({ answer: "Fish [1].", steps: { prompt: promptStep } });
    await say(steps({ answer: answerStep }), done);
    await say();
    expect(ask.current.answer.state).toBe("done");
    expect(ask.current.answer.steps).toEqual({ ...searchSteps, prompt: promptStep, answer: answerStep });
  });

  it("stays as far as it got when the answer is stopped", async () => {
    const ask = await open();
    await act(async () => ask.current.ask("What do penguins eat?"));
    await say(steps(searchSteps), steps({ prompt: promptStep }), ["token", { token: "Fi" }]);
    await act(async () => ask.current.answer.cancel());
    expect(ask.current.answer).toMatchObject({ state: "done", cutShort: "stopped" });
    expect(ask.current.answer.steps).toEqual({ ...searchSteps, prompt: promptStep });
  });

  it("is never another answer's: gone with the next question, and not there for one kept from before", async () => {
    const ask = await open();
    await act(async () => ask.current.ask("What do penguins eat?"));
    await say(steps(searchSteps), done);
    await say();
    await act(async () => ask.current.followUp("And where do they live?"));
    expect(ask.current.answer).toMatchObject({ state: "streaming", steps: null });
    await say(steps(searchSteps), done);
    await say();
    const { id } = ask.current.conversation!;
    act(() => ask.current.clear());
    act(() => ask.current.openConversation(id));
    expect(ask.current.answer).toMatchObject({ state: "done", answer: "Fish [1].", steps: null });
  });

  it("comes with a search for passages only, too", async () => {
    const ask = await open();
    act(() => ask.current.setMode("passages"));
    await act(async () => ask.current.ask("What do penguins eat?"));
    expect(ask.current.passages.steps).toEqual(searchSteps);
    expect(bodies("/api/v1/search")).toMatchObject([{ query: "What do penguins eat?", return_steps: true }]);
    act(() => ask.current.clear());
    expect(ask.current.passages.steps).toBeNull();
  });
});
