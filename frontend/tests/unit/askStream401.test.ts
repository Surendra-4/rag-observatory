import { afterEach, describe, expect, it, vi } from "vitest";
import { streamAsk } from "@/lib/api/ask";
import { ApiError } from "@/lib/api/errors";
import { getToken, setToken } from "@/lib/auth/token";
import { refusedForNow } from "./studyServer";

describe("a refused question", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setToken(null);
  });

  async function ask() {
    for await (const _ of streamAsk({ query: "Which night?" })) void _;
  }

  it("drops the token it was sent with", async () => {
    setToken("old-token");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 401 })));
    await expect(ask()).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBeNull();
  });

  it("says why in the server's own words", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refusedForNow("questions")));
    await expect(ask()).rejects.toMatchObject({ status: 429, code: "too_many_requests", message: "Too many questions. Try again in 20 seconds.", requestId: "req-1" });
  });

  it("leaves a newer token alone: the password was changed while the question was on its way", async () => {
    setToken("old-token");
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })));
    const asked = ask();
    setToken("new-token");
    answer(new Response("", { status: 401 }));
    await expect(asked).rejects.toBeInstanceOf(ApiError);
    expect(getToken()).toBe("new-token");
  });
});
