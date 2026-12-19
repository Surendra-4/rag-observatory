import { afterEach, describe, expect, it, vi } from "vitest";
import { streamAsk } from "@/lib/api/ask";
import { ApiError } from "@/lib/api/errors";
import { getToken, setToken } from "@/lib/auth/token";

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
