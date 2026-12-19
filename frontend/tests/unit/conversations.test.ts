import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RetrievalResult } from "@/lib/api";
import {
  FORGOTTEN_EVENT, KEEP, answered, beingWritten, deleteAllConversations, deleteConversation, doneWriting, forgetConversations, isDeleted, keepOpenHere,
  markWriting, newTurn, openHere, readConversations, saveTurn, wasForgotten,
  type Conversation, type SavedTurn,
} from "@/lib/ask/conversations";

const source = (text: string, extra: Partial<RetrievalResult> = {}): RetrievalResult => ({
  text, chunk_id: "doc_1:0:aaaa0001", doc_id: "doc_1", document_name: "Lease.pdf", source_path: "/srv/files/owner-7/Lease.pdf", page_number: 2,
  chunk_index: 0, hybrid_score: 0.03, rrf_score: 0.03, vector_rank: 1, bm25_rank: 2, rerank_score: null, metadata: { owner_id: "owner-7" }, ...extra,
});

let made = 0;
const done = (question: string, answer = "Three weeks [1].", sources = [source("Guests may stay three weeks.")]): SavedTurn => ({
  id: `t${++made}`, question, mode: "answer", answer, sources, searchQuery: question, state: "done",
});
const conversation = (turns: SavedTurn[] = [done("How long can guests stay?")], id = `c${++made}`): Conversation => ({ id, at: 0, lookIn: null, turns });

/** Saves a whole conversation, turn by turn, 1 ms after the last save, so "newest" is well defined. */
function save(userId: string, c: Conversation): Conversation[] {
  let list: Conversation[] = [];
  for (const t of c.turns) {
    vi.advanceTimersByTime(1);
    list = saveTurn(userId, c, t).list;
  }
  return list;
}
const saveAll = (userId: string, cs: Conversation[]) => cs.reduce<Conversation[]>((_, c) => save(userId, c), []);
const stored = (userId: string) => window.localStorage.getItem(`vf_conversations_${userId}`);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("saving conversations in this browser", () => {
  it("keeps every turn as it was shown, newest conversation first", () => {
    const first = conversation([done("How long can guests stay?"), newTurn("And pets?", "answer")]);
    const second = conversation([{ id: "p1", question: "Bins", mode: "passages", answer: "", sources: [source("Bins go out on Tuesday.")], searchQuery: null, state: "done" }]);
    const kept = saveAll("u1", [first, second]);

    expect(kept.map((c) => c.id)).toEqual([second.id, first.id]);
    expect(readConversations("u1")).toEqual(kept);
    expect(kept[1].at).toBe(Date.now() - 1); // when it was last asked in
    expect(kept[1].turns.map((t) => [t.question, t.state])).toEqual([["How long can guests stay?", "done"], ["And pets?", "asking"]]);
    expect(kept[0].turns[0].sources[0]).toMatchObject({ text: "Bins go out on Tuesday.", document_name: "Lease.pdf", page_number: 2, hybrid_score: 0.03, bm25_rank: 2 });
  });

  it("keeps what a passage card needs, not where the file sits on the server", () => {
    save("u1", conversation());
    expect(stored("u1")).not.toMatch(/srv\/files|owner-7/);
  });

  it("puts a turn in by its id: an answer replaces its question, a new question goes after", () => {
    const c = conversation([done("First?"), newTurn("Second?", "answer")]);
    save("u1", c);
    const second = answered(c.turns[1], { answer: "Three weeks at", sources: [source("x")], searchQuery: "second question" });
    const { conversation: now } = saveTurn("u1", c, second);
    expect(now?.turns.map((t) => [t.question, t.state, t.answer])).toEqual([["First?", "done", "Three weeks [1]."], ["Second?", "done", "Three weeks at"]]);
    expect(readConversations("u1")).toHaveLength(1);
  });

  it("marks an answer in as it was shown, and an error as no answer at all", () => {
    const asking = newTurn("Second?", "answer");
    expect(answered(asking, { answer: "Three weeks at", sources: [source("x")], searchQuery: "q" })).toMatchObject({ id: asking.id, answer: "Three weeks at", state: "done" });
    const failed = answered(asking, { answer: "Guests may", sources: [source("x")], searchQuery: null, error: "Ollama is unreachable" });
    expect(failed).toMatchObject({ answer: "", state: "failed", error: "Ollama is unreachable" });
    expect(failed.sources).toHaveLength(1);
  });
});

describe("two tabs with one conversation", () => {
  it("never writes over a turn another tab asked, and keeps both in the order asked", () => {
    const c = conversation([done("First?")]);
    save("u1", c);
    // Both tabs hold the conversation as it was; each asks a follow-up.
    const one = newTurn("Asked in tab one?", "answer");
    const two = newTurn("Asked in tab two?", "answer");
    saveTurn("u1", { ...c, turns: [...c.turns, one] }, one);
    saveTurn("u1", { ...c, turns: [...c.turns, two] }, two);
    // Each answer goes back into its own question, wherever that now is.
    saveTurn("u1", c, answered(one, { answer: "One.", sources: [], searchQuery: null }));
    saveTurn("u1", c, answered(two, { answer: "Two.", sources: [], searchQuery: null }));

    expect(readConversations("u1")[0].turns.map((t) => [t.question, t.answer])).toEqual([
      ["First?", "Three weeks [1]."], ["Asked in tab one?", "One."], ["Asked in tab two?", "Two."],
    ]);
  });

  it("never writes back a conversation deleted in another tab", () => {
    const [a, b] = [conversation(), conversation()];
    saveAll("u1", [a, b]);
    expect(deleteConversation("u1", a.id).map((c) => c.id)).toEqual([b.id]);
    expect(isDeleted("u1", a.id)).toBe(true);

    const late = newTurn("Still here?", "answer");
    const result = saveTurn("u1", { ...a, turns: [...a.turns, late] }, late);
    expect(result).toMatchObject({ deleted: true, conversation: null });
    expect(readConversations("u1").map((c) => c.id)).toEqual([b.id]);
  });

  it("keeps all deleted after 'Delete all', and lets a conversation dropped only for room come back", () => {
    const [a, b] = [conversation(), conversation()];
    saveAll("u1", [a, b]);
    expect(deleteAllConversations("u1")).toEqual([]);
    expect(stored("u1")).not.toBeNull(); // the list stays, empty, so other tabs are not told to sign out
    expect(saveTurn("u1", b, b.turns[0]).deleted).toBe(true);

    const dropped = conversation([done("Old?")]);
    const fresh = newTurn("Again?", "answer");
    expect(saveTurn("u1", { ...dropped, turns: [...dropped.turns, fresh] }, fresh).conversation?.turns.map((t) => t.question)).toEqual(["Old?", "Again?"]);
  });
});

describe("limits", () => {
  it(`keeps at most ${KEEP.conversations} conversations, dropping the oldest`, () => {
    const all = Array.from({ length: KEEP.conversations + 2 }, () => conversation());
    const kept = saveAll("u1", all);
    expect(kept).toHaveLength(KEEP.conversations);
    expect(kept.map((c) => c.id)).toEqual(all.slice(2).reverse().map((c) => c.id));
  });

  it("drops earlier passages first, then the oldest turns, but never the last one", () => {
    const big = (n: number) => [source("p".repeat(KEEP.chars / 4)), source(`passage ${n}`)];
    const turns = Array.from({ length: 6 }, (_, i) => done(`Question ${i + 1}?`, `Answer ${i + 1}.`, big(i + 1)));
    const [kept] = save("u1", conversation(turns));

    expect(JSON.stringify(kept.turns).length).toBeLessThanOrEqual(KEEP.chars);
    expect(kept.turns.map((t) => t.question)).toEqual(turns.map((t) => t.question)); // the words of every turn stay
    expect(kept.turns.at(-1)?.sources).toHaveLength(2); // the last answer can still show where it says so
    expect(kept.turns[0].sources).toEqual([]);

    const huge = Array.from({ length: 4 }, (_, i) => done(`Long ${i}?`, "a".repeat(KEEP.chars / 2), []));
    const [cut] = save("u1", conversation(huge));
    expect(cut.turns.map((t) => t.question)).toEqual(["Long 3?"]);
  });

  it("drops the oldest conversations when the browser is full, and keeps the newest", () => {
    const old = Array.from({ length: 5 }, () => conversation());
    saveAll("u1", old);
    const real = window.localStorage.setItem;
    // Room for about three conversations from here on.
    const room = (stored("u1")?.length ?? 0) * (3 / 5) + 50;
    vi.spyOn(window.localStorage, "setItem").mockImplementation((key: string, value: string) => {
      if (value.length > room) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      real(key, value);
    });

    const kept = save("u1", conversation());
    expect(kept.map((c) => c.id)).toEqual([kept[0].id, old[4].id, old[3].id]);
    expect(readConversations("u1")).toEqual(kept);
  });

  it("never throws when the browser keeps nothing at all", () => {
    save("u1", conversation());
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    const before = readConversations("u1");
    const c = conversation();
    expect(saveTurn("u1", c, c.turns[0])).toEqual({ list: before, conversation: null, deleted: false });
    expect(deleteConversation("u1", before[0].id)).toEqual(before);
    expect(() => markWriting("u1", "t")).not.toThrow();
  });

  it("never throws when storage is blocked outright", () => {
    const local = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    const blocked = () => { throw new DOMException("Access is denied.", "SecurityError"); };
    Object.defineProperty(window, "localStorage", { configurable: true, get: blocked });
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(blocked);
    try {
      const c = conversation();
      expect(readConversations("u1")).toEqual([]);
      expect(saveTurn("u1", c, c.turns[0]).conversation).toBeNull();
      expect(() => forgetConversations("u1")).not.toThrow();
      expect(() => keepOpenHere("u1", "c1")).not.toThrow();
      expect(openHere("u1")).toBeNull();
      expect(() => markWriting("u1", "t")).not.toThrow();
      expect(beingWritten("u1", "t")).toBe(false);
    } finally {
      Object.defineProperty(window, "localStorage", local);
    }
  });
});

describe("reading back whatever is in storage", () => {
  const good = () => JSON.parse(JSON.stringify({ id: "good", at: 5, lookIn: { id: "doc_1", name: "Lease.pdf" }, turns: [done("Fine?")] }));
  const put = (value: unknown) => window.localStorage.setItem("vf_conversations_u1", typeof value === "string" ? value : JSON.stringify(value));

  it.each([
    ["not JSON", "{oops"],
    ["null", "null"],
    ["a list", [good()]],
    ["another version", { version: 2, conversations: [good()] }],
    ["no list", { version: 1, conversations: "many" }],
  ])("ignores %s", (_, value) => {
    put(value);
    expect(readConversations("u1")).toEqual([]);
  });

  it("leaves out each conversation that is not as written, and keeps the rest", () => {
    const broken = [
      null, 7, "text", { ...good(), id: 3 }, { ...good(), at: "today" }, { ...good(), turns: [] }, { ...good(), turns: "x" },
      { ...good(), lookIn: "doc_1" }, { ...good(), lookIn: { name: "Lease.pdf" } },
      { ...good(), turns: [{ ...done("Q"), id: undefined }] },
      { ...good(), turns: [{ ...done("Q"), mode: "chat" }] },
      { ...good(), turns: [{ ...done("Q"), state: "thinking" }] },
      { ...good(), turns: [{ ...done("Q"), answer: null }] },
      { ...good(), turns: [{ ...done("Q"), error: 404 }] },
      { ...good(), turns: [{ ...done("Q"), sources: [{ text: "no score" }] }] },
      { ...good(), turns: [{ ...done("Q"), sources: [{ ...source("x"), page_number: "two" }] }] },
      { ...good(), turns: [{ ...done("Q"), sources: "x" }] },
    ];
    put({ version: 1, conversations: [...broken, good(), { ...good(), id: "nameless", lookIn: { id: "doc_9" } }], deleted: ["x", 5] });

    const read = readConversations("u1");
    expect(read.map((c) => c.id)).toEqual(["good", "nameless"]);
    expect(read[1].lookIn).toEqual({ id: "doc_9", name: null });
    expect(isDeleted("u1", "x")).toBe(true);
  });

  it("ignores writing marks that are not times", () => {
    window.localStorage.setItem("vf_writing_u1", JSON.stringify({ t1: "now", t2: Date.now() }));
    expect(beingWritten("u1", "t1")).toBe(false);
    expect(beingWritten("u1", "t2")).toBe(true);
    window.localStorage.setItem("vf_writing_u1", "[oops");
    expect(beingWritten("u1", "t2")).toBe(false);
  });
});

describe("an answer being written", () => {
  it("is being written while its page says so, and not after it stops or goes quiet", () => {
    markWriting("u1", "t1");
    expect(beingWritten("u1", "t1")).toBe(true);
    expect(beingWritten("u2", "t1")).toBe(false);
    vi.advanceTimersByTime(9_000);
    expect(beingWritten("u1", "t1")).toBe(true);
    vi.advanceTimersByTime(2_000); // the page went without a word
    expect(beingWritten("u1", "t1")).toBe(false);

    markWriting("u1", "t1");
    doneWriting("u1", "t1");
    expect(beingWritten("u1", "t1")).toBe(false);
    expect(window.localStorage.getItem("vf_writing_u1")).toBeNull();
  });
});

describe("accounts", () => {
  it("keeps each account's conversations apart", () => {
    const mine = conversation();
    save("alice", mine);
    expect(readConversations("bob")).toEqual([]);
    save("bob", conversation());
    expect(readConversations("alice").map((c) => c.id)).toEqual([mine.id]);
  });

  it("remembers which conversation is open in this tab, per account", () => {
    keepOpenHere("alice", "c1");
    expect(openHere("alice")).toBe("c1");
    expect(openHere("bob")).toBeNull();
    keepOpenHere("alice", null);
    expect(openHere("alice")).toBeNull();
  });

  it("forgets everything of one account, says so to this tab, and leaves other accounts be", () => {
    save("alice", conversation());
    keepOpenHere("alice", "c1");
    markWriting("alice", "t1");
    window.localStorage.setItem("vf_recent_alice", JSON.stringify(["How long can guests stay?"]));
    save("bob", conversation());
    keepOpenHere("bob", "c2");
    const heard: unknown[] = [];
    const listen = (e: Event) => heard.push((e as CustomEvent).detail);
    window.addEventListener(FORGOTTEN_EVENT, listen);

    forgetConversations("alice");
    window.removeEventListener(FORGOTTEN_EVENT, listen);
    expect(heard).toEqual(["alice"]);
    for (const key of ["vf_conversations_alice", "vf_writing_alice", "vf_recent_alice"]) expect(window.localStorage.getItem(key)).toBeNull();
    expect(openHere("alice")).toBeNull();
    expect(readConversations("bob")).toHaveLength(1);
    expect(openHere("bob")).toBe("c2");
  });

  it("tells a forgetting in another tab from other changes there", () => {
    expect(wasForgotten("alice", { key: "vf_conversations_alice", newValue: null })).toBe(true);
    expect(wasForgotten("alice", { key: null, newValue: null })).toBe(true); // storage cleared outright
    expect(wasForgotten("alice", { key: "vf_conversations_alice", newValue: "{}" })).toBe(false);
    expect(wasForgotten("alice", { key: "vf_conversations_bob", newValue: null })).toBe(false);
    expect(wasForgotten("alice", { key: "vf_writing_alice", newValue: null })).toBe(false);
  });
});
