import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch, UNREACHABLE } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { streamAsk } from "@/lib/api/ask";
import { installModel } from "@/lib/api/models";
import { asError } from "@/lib/utils/asError";

const events = (...all: string[]) => new Response(all.map((event) => `${event}\n\n`).join(""), { status: 200 });

let warned: ReturnType<typeof vi.spyOn>;
let complained: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  complained = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a request that got no answer", () => {
  it("keeps what the browser said of it as the cause, and in the console", async () => {
    const cause = new TypeError("Failed to fetch");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    const error = await apiFetch("/api/v1/status").catch((e: unknown) => e) as ApiError;
    expect(error).toMatchObject({ code: "network_error", message: UNREACHABLE });
    expect(error.cause).toBe(cause);
    expect(warned).toHaveBeenCalledWith(UNREACHABLE, cause);
  });

  it("does so too when the answer broke off on its way", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"documents": [', { status: 200 })));
    const error = await apiFetch("/api/v1/documents").catch((e: unknown) => e) as ApiError;
    expect(error.code).toBe("network_error");
    expect(error.cause).toBeInstanceOf(SyntaxError);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it("is no news when the page called it off itself", async () => {
    const left = new AbortController();
    left.abort();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError")));
    await expect(apiFetch("/api/v1/status", { signal: left.signal })).rejects.toBeInstanceOf(ApiError);
    expect(warned).not.toHaveBeenCalled();
  });
});

describe("an answer whose connection fails", () => {
  const read = async (signal?: AbortSignal) => { for await (const event of streamAsk({ query: "How long?" }, signal)) void event; };

  it("leaves the reason in the console, unless the person stopped it", async () => {
    const cause = new TypeError("network error");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));
    await expect(read()).rejects.toBe(cause);
    expect(warned).toHaveBeenCalledWith("The answer did not come, or broke off on its way:", cause);
    warned.mockClear();
    const stopped = new AbortController();
    stopped.abort();
    await expect(read(stopped.signal)).rejects.toBe(cause);
    expect(warned).not.toHaveBeenCalled();
  });
});

describe("an event of an answer that cannot be read", () => {
  it("is left out and reported, and the answer goes on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => events('event: token\ndata: {"token":"Three"}', 'event: token\ndata: {"tok', "event: token\ndata: {}", 'event: applause\ndata: {}', 'event: done\ndata: {"answer":"Three weeks"}')));
    const got = [];
    for await (const event of streamAsk({ query: "How long?" })) got.push(event);
    expect(got).toEqual([{ type: "token", token: "Three" }, { type: "done", answer: "Three weeks" }]);
    expect(complained).toHaveBeenCalledTimes(2);
    expect(warned).toHaveBeenCalledWith("The answer brought an event this page does not know: “applause”.");
  });
});

describe("an event of a model being installed that cannot be read", () => {
  it("still counts as what it is, and is reported", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => events("event: progress\ndata: {\"percent\": 40}", "event: error\ndata: <html>")));
    const got: unknown[] = [];
    await installModel("tinyllama", "ollama", (event, data) => got.push([event, data]));
    expect(got).toEqual([["progress", { percent: 40 }], ["error", {}]]);
    expect(complained).toHaveBeenCalledTimes(1);
  });
});

describe("an answer of another shape than the page knows", () => {
  const TOLD = "What the server sent could not be read. Load the page again. If that does not help, tell whoever runs the site.";

  it("is told in plain words, and not in those of the browser", () => {
    for (const broke of [
      new TypeError("Cannot read properties of null (reading 'in_use')"), new TypeError("Cannot destructure property 'source_path' of 'object null' as it is null."),
      new TypeError("null is not an object (evaluating 'a.in_use')"), new TypeError("can't access property \"in_use\", a is null"), new TypeError("a.map is not a function"), new ReferenceError("a is not defined"),
    ]) {
      const error = asError(broke);
      expect(error.message).toBe(TOLD);
      expect(error.cause).toBe(broke);
      expect(complained).toHaveBeenLastCalledWith("What came could not be read.", broke);
    }
  });

  it("leaves what was written for a person as it is", () => {
    for (const error of [new Error("Give the pipeline a name first."), new TypeError("Cells must be a number, not “many”."), new RangeError("a query of 3 numbers cannot be compared with vectors of 4")]) expect(asError(error)).toBe(error);
    expect(asError("no").message).toBe("no");
  });
});
