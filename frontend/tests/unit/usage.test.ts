import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth/token";
import { EVERY_RECIPE } from "@/lib/lab/recipes";
import { count, counting, SENT_BY_PAGES, setCounted } from "@/lib/usage";
import { signInAs } from "../setup/accountServer";
import { held, json, standInForFetch, type Sent } from "./studyServer";

/** What the server says of counting: for all, and for the account. */
let server: { counts?: boolean; account: boolean };
let down: boolean;
let sent: Sent[];
let seen: DocumentVisibilityState;

/** The events that went out, call by call. */
const calls = () => sent.filter(({ path }) => path === "/api/v1/usage").map(({ body }) => (body as { events: unknown[] }).events);
const asked = (path: string) => sent.filter((s) => s.path === path).length;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const hide = () => { seen = "hidden"; document.dispatchEvent(new Event("visibilitychange")); };

beforeEach(() => {
  vi.useFakeTimers();
  [server, down, seen] = [{ counts: true, account: true }, false, "visible"];
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen);
  sent = standInForFetch(({ path, method, body }) => {
    if (down) throw new TypeError("Failed to fetch");
    if (path === "/api/v1/auth/providers") return { password: true, google: false, github: false, auth_required: true, usage_counted: server.counts, request_id: "r" };
    if (path === "/api/v1/account/usage") {
      if (method === "PUT") server.account = (body as { counted: boolean }).counted;
      return { counted: server.account };
    }
    return new Response(null, { status: 204 });
  });
  signInAs("asha");
});

afterEach(() => {
  setToken(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what is sent", () => {
  it("is the name, the word and the whole numbers of an event, as the account that did it", async () => {
    count("index_built", { kind: "hnsw", n: 26, ms: 140.4 });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "index_built", kind: "hnsw", n: 26, ms: 140 }]]);
    expect(sent.at(-1)).toMatchObject({ method: "POST", authorization: expect.stringMatching(/^Bearer /) });
  });

  it("is nothing that is not on the list: no other name, word or field, and no number that is none", async () => {
    const any = count as unknown as (name: string, facts: object) => void;
    any("asked", { kind: "answered", n: 3 }); // the server counts that one itself
    any("toString", {});
    any("page_read", { kind: "/files/doc_1" });
    any("index_built", { kind: "hnsw", n: NaN, ms: 1 });
    any("stress_run", { n: 1000, question: "Who pays for repairs?" });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "stress_run", n: 1000 }]]);
  });

  it("takes neither a cookie nor the address of the page along, and outlives the page", async () => {
    const init = vi.fn();
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", (address: string, options: RequestInit) => { if (address.endsWith("/api/v1/usage")) init(options); return send(address, options); });
    count("stress_run", { n: 1000 });
    await wait(1000);
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ credentials: "omit", referrerPolicy: "no-referrer", keepalive: true }));
  });

  it("names the kinds of index as the lab does", () => {
    expect([...SENT_BY_PAGES.index_built.kinds].sort()).toEqual(EVERY_RECIPE.map(({ kind }) => kind).sort());
  });
});

describe("when it is sent", () => {
  it("goes together: soon the first time, and then after a while, at twenty, or as the page goes out of sight", async () => {
    count("page_read", { kind: "indexes" });
    count("question_tried", { kind: "flat" });
    await wait(1000);
    expect(calls().map((events) => events.length)).toEqual([2]);

    count("page_read", { kind: "ask" });
    await wait(9000);
    expect(calls()).toHaveLength(1);
    await wait(1000);
    expect(calls()).toHaveLength(2);

    for (let i = 0; i < 20; i++) count("benchmark_run", { n: 2 });
    expect(calls().at(-1)).toHaveLength(20);

    count("page_read", { kind: "files" });
    hide();
    expect(calls().at(-1)).toEqual([{ name: "page_read", kind: "files" }]); // at once: the page may be gone in a moment
    expect(asked("/api/v1/auth/providers")).toBe(1);
    expect(asked("/api/v1/account/usage")).toBe(1);
  });

  it("does not matter to the page when it fails or is refused", async () => {
    const failed = vi.fn();
    process.on("unhandledRejection", failed);
    down = true;
    count("stress_run", { n: 1 });
    await wait(1000);
    down = false;
    count("stress_run", { n: 2 });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "stress_run", n: 1 }, { name: "stress_run", n: 2 }]]); // it waited until the server could be asked
    vi.stubGlobal("fetch", async () => json({ code: "too_many_requests", message: "Too many" }, 429));
    count("stress_run", { n: 3 });
    await wait(10_000);
    vi.stubGlobal("fetch", () => { throw new TypeError("Failed to fetch"); });
    count("stress_run", { n: 4 });
    await wait(10_000);
    process.off("unhandledRejection", failed);
    expect(failed).not.toHaveBeenCalled();
  });
});

describe("whose is counted", () => {
  it.each([["says that it does not", false], ["does not say", undefined]])("nobody’s, where the server %s", async (_, counts) => {
    server.counts = counts;
    count("page_read", { kind: "ask" });
    await wait(20_000);
    count("page_read", { kind: "files" });
    hide();
    expect(calls()).toEqual([]);
    expect(asked("/api/v1/account/usage")).toBe(0);
    await expect(counting()).resolves.toEqual({ server: false, here: false });
  });

  it("not that of an account that has it off", async () => {
    server.account = false;
    count("page_read", { kind: "ask" });
    await wait(20_000);
    expect(calls()).toEqual([]);
    await expect(counting()).resolves.toEqual({ server: true, here: false });
  });

  it("of someone who is not signed in, only the public pages, without a sign-in", async () => {
    setToken(null);
    count("page_read", { kind: "home" });
    count("page_read", { kind: "files" });
    count("stress_run", { n: 1000 });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "page_read", kind: "home" }]]);
    expect(sent.at(-1)!.authorization).toBeUndefined();
    expect(asked("/api/v1/account/usage")).toBe(0);
  });

  it("never as somebody else’s: what still waits when the account changes is dropped", async () => {
    count("stress_run", { n: 1 });
    signInAs("ben");
    await wait(20_000);
    expect(calls()).toEqual([]);
    count("stress_run", { n: 2 });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "stress_run", n: 2 }]]);
    expect(asked("/api/v1/account/usage")).toBe(1);
  });
});

describe("the switch", () => {
  it("stops it at the press, with what still waits, and starts it again", async () => {
    count("stress_run", { n: 1 });
    await wait(1000);
    count("stress_run", { n: 2 });
    const off = setCounted(false);
    hide();
    count("stress_run", { n: 3 });
    await expect(off).resolves.toEqual({ server: true, here: false });
    await wait(20_000);
    expect(calls()).toHaveLength(1);
    expect(sent.find(({ method }) => method === "PUT")!.body).toEqual({ counted: false });

    await expect(setCounted(true)).resolves.toEqual({ server: true, here: true });
    count("stress_run", { n: 4 });
    await wait(10_000);
    expect(calls().at(-1)).toEqual([{ name: "stress_run", n: 4 }]);
  });

  it("that could not be saved changes nothing: the server is asked how it stands", async () => {
    await counting();
    down = true;
    await expect(setCounted(false)).rejects.toThrow("Couldn’t reach the server");
    down = false;
    count("stress_run", { n: 1 });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "stress_run", n: 1 }]]);
  });

  it("does not carry over to who signs in while it is being saved", async () => {
    const answer = held<Response>();
    const send = globalThis.fetch;
    vi.stubGlobal("fetch", (address: string, init: RequestInit) => (init.method === "PUT" ? answer.promise : send(address, init)));
    const off = setCounted(false);
    signInAs("ben");
    answer.give(json({ counted: false }));
    await off;
    count("stress_run", { n: 5 });
    await wait(1000);
    expect(calls()).toEqual([[{ name: "stress_run", n: 5 }]]);
  });
});
