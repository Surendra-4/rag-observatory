import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth/token";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { count, PAGES_WITH_PIPELINES, SENT_BY_PAGES, SENT_WITH_PIPELINES } from "@/lib/usage";
import { COUNTED, COUNTED_WITH_PIPELINES, countedWith, PUBLIC_PAGE_NAMES_WITH_PIPELINES } from "@/lib/usageWords";
import { signInAs } from "../setup/accountServer";
import { codeIn } from "../setup/appCode";
import { standInForFetch, type Sent } from "./studyServer";

/** WITH_PIPELINES of the server's src/usage.py: the name, who sends it, its words, and which numbers go with it. */
const onTheServer = [...codeIn("../src").matchAll(/^ {4}(\w+)=Event\("(server|page)"(?:, \(([^)]*)\))?(?:, frozenset\(\{(.*)\}\))?\)/gm)]
  .map(([, name, sentBy, words = "", numbers = ""]) => ({ name, sentBy, words: wordsIn(words), numbers: wordsIn(numbers) }));

function wordsIn(text: string): string[] {
  return Array.from(text.matchAll(/"(\w+)"/g), ([, word]) => word);
}

describe("what is counted only on a server with pipelines", () => {
  it("is what the server's own list has, sent by the same side with the same words and numbers", () => {
    expect(onTheServer).toHaveLength(5);
    const { page_read, ...others } = COUNTED_WITH_PIPELINES;
    expect(Object.keys(others).sort()).toEqual(onTheServer.map(({ name }) => name).sort());
    expect(page_read.what).toBe(COUNTED.page_read.what);
    const fromPages = onTheServer.filter(({ sentBy }) => sentBy === "page");
    expect(Object.fromEntries(fromPages.map(({ name, words, numbers }) => [name, { kinds: words, numbers }]))).toEqual(SENT_WITH_PIPELINES);
    const listOf = (name: string) => wordsIn(codeIn("../src").match(new RegExp(`^${name} = \\(([^)]*)\\)`, "m"))![1]);
    expect(PAGES_WITH_PIPELINES).toEqual([...listOf("PUBLIC_PAGES_WITH_PIPELINES"), ...listOf("PAGES_WITH_PIPELINES")]);
    expect(Object.keys(PUBLIC_PAGE_NAMES_WITH_PIPELINES)).toEqual(listOf("PUBLIC_PAGES_WITH_PIPELINES"));
  });

  it("has a word for every fact, as the Privacy page says it", () => {
    for (const { name, words, numbers } of onTheServer) {
      const { facts } = COUNTED_WITH_PIPELINES[name as keyof typeof COUNTED_WITH_PIPELINES];
      for (const word of words) expect(facts.toLowerCase()).toContain(name === "measured" ? word : word.replaceAll("_", " "));
      expect(/how many/i.test(facts)).toBe(numbers.includes("n"));
      expect(/how long/i.test(facts)).toBe(numbers.includes("ms"));
    }
    const said = { learn: "How it works", post: "a post", file: "a file" } as Record<string, string>;
    for (const kind of [...SENT_BY_PAGES.page_read.kinds, ...PAGES_WITH_PIPELINES]) {
      expect(COUNTED_WITH_PIPELINES.page_read.facts.toLowerCase()).toContain((said[kind] ?? kind).toLowerCase());
    }
  });

  it("stands apart from what is counted everywhere, which is all that the Privacy page of a server without them lists", () => {
    expect(Object.keys(COUNTED).filter((name) => name !== "page_read" && Object.hasOwn(COUNTED_WITH_PIPELINES, name))).toEqual([]);
    expect(COUNTED.page_read.facts).not.toMatch(/pipeline|Build|Evaluate/);
    expect(countedWith(false)).toBe(COUNTED);
    expect(countedWith(true)).toEqual({ ...COUNTED, ...COUNTED_WITH_PIPELINES });
  });
});

describe("a page tells of them", () => {
  let sent: Sent[];
  let has: boolean | undefined;
  const calls = () => sent.filter(({ path }) => path === "/api/v1/usage").map(({ body }) => (body as { events: unknown[] }).events);

  beforeEach(() => {
    vi.useFakeTimers();
    sent = standInForFetch(({ path }) => {
      if (path === "/api/v1/auth/providers") return { password: true, google: false, github: false, auth_required: true, usage_counted: true, ...(has ? { pipelines: true } : {}), request_id: "r" };
      return path === "/api/v1/account/usage" ? { counted: true } : new Response(null, { status: 204 });
    });
    signInAs("asha");
  });
  afterEach(() => {
    setToken(null);
    noteWhatTheServerSays({});
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([[true, 3], [undefined, 1]] as const)("where the server has pipelines (%s), and not otherwise", async (pipelines, many) => {
    has = pipelines;
    count("page_read", { kind: "build" });
    count("pipeline_exported", { kind: "link" });
    count("page_read", { kind: "ask" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toHaveLength(many);
    expect(calls()[0]).toContainEqual({ name: "page_read", kind: "ask" });
  });
});
