import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth/token";
import { useSetup, type UseSetup } from "@/lib/hooks/useSetup";
import { signInAs } from "../setup/accountServer";
import { held, json, standInForFetch, type Sent } from "./studyServer";

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who.id ? { id: who.id } : null }) }));

/** Only what the tests look at; studyApi.test.ts has the whole of it. */
let chatModel: string;
let sent: Sent[];
let wait: Promise<unknown> | null;
let down: boolean;

beforeEach(() => {
  who.id = "asha";
  signInAs("asha");
  chatModel = "first-model";
  [wait, down] = [null, false];
  sent = standInForFetch(async () => {
    const setup = { chat_model: { provider: "Groq", model: chatModel } };
    await wait;
    return down ? json({ code: "service_unavailable", message: "The server is starting." }, 503) : setup;
  });
});

afterEach(() => {
  cleanup();
  act(() => setToken(null));
  vi.unstubAllGlobals();
});

const model = (s: UseSetup) => s.setup?.chat_model?.model;

describe("useSetup", () => {
  it("asks the server once, however many components use it and whenever they appear", async () => {
    const seen: UseSetup[] = [];
    function Uses({ i }: { i: number }) {
      seen[i] = useSetup();
      return null;
    }
    const answer = held<void>();
    wait = answer.promise;
    const { rerender } = render(<>{[0, 1, 2, 3].map((i) => <Uses key={i} i={i} />)}</>);
    expect(seen.map((s) => s.loading)).toEqual([true, true, true, true]);
    rerender(<>{[0, 1, 2, 3, 4].map((i) => <Uses key={i} i={i} />)}</>); // one more while it is on its way
    await act(async () => { answer.give(); });
    expect(seen.map(model)).toEqual(Array(5).fill("first-model"));
    expect(new Set(seen.map((s) => s.setup)).size).toBe(1);

    rerender(<></>);
    const later = renderHook(() => useSetup());
    expect(later.result.current).toMatchObject({ loading: false, error: null, setup: { chat_model: { model: "first-model" } } });
    await act(async () => {});
    expect(sent).toHaveLength(1);
  });

  it("asks again when told to, as after the admin changed a setting, and shows the old one until then", async () => {
    const { result } = renderHook(() => useSetup());
    await waitFor(() => expect(model(result.current)).toBe("first-model"));
    chatModel = "second-model";
    const answer = held<void>();
    wait = answer.promise;
    act(() => result.current.reload());
    expect(result.current.loading).toBe(true);
    expect(model(result.current)).toBe("first-model");
    await act(async () => { answer.give(); });
    expect(model(result.current)).toBe("second-model");
    expect(sent).toHaveLength(2);
  });

  it("says why it failed, and tries again only when told to", async () => {
    down = true;
    const { result } = renderHook(() => useSetup());
    await waitFor(() => expect(result.current.error).toMatchObject({ status: 503, message: "The server is starting." }));
    expect(result.current).toMatchObject({ setup: null, loading: false });
    await act(async () => {});
    expect(sent).toHaveLength(1);
    down = false;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current).toMatchObject({ error: null, loading: false, setup: { chat_model: { model: "first-model" } } }));
  });

  it("asks nothing, and waits for nothing, while nobody is signed in", async () => {
    who.id = "";
    const { result } = renderHook(() => useSetup());
    await act(async () => {});
    expect(sent).toHaveLength(0);
    expect(result.current).toMatchObject({ setup: null, loading: false, error: null });
  });
});
