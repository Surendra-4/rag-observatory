import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSyncResponse, KeptConversation, KeptTurn, RetrievalResult } from "@/lib/api";
import {
  FORGOTTEN_EVENT, KEEP, answered, beingWritten, deleteAllConversations, deleteConversation, doneWriting, forgetConversations, isDeleted, keepOpenHere,
  markWriting, newTurn, openHere, readConversations, saveTurn, takeIn, toSend, wasForgotten,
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

describe("handing in what the server does not have", () => {
  it("sends answered turns once, with their passages by id only, and keeps an unanswered question here", () => {
    const c = conversation([done("First?"), newTurn("Second?", "answer")]);
    save("u1", c);
    const request = toSend("u1");
    expect(request.have).toEqual({});
    expect(request.changed).toEqual([{
      id: c.id, at: expect.any(Number), look_in: null, turns: [{
        id: c.turns[0].id, question: "First?", mode: "answer", answer: "Three weeks [1].", state: "done", error: null, cut_short: null, search_query: "First?",
        sources: [{ chunk_id: "doc_1:0:aaaa0001", doc_id: "doc_1", hybrid_score: 0.03, rrf_score: 0.03, vector_rank: 1, bm25_rank: 2, rerank_score: null }], before: null,
      }],
    }]);

    takeIn("u1", request, got({ saved: { [c.id]: 7 } }));
    expect(toSend("u1")).toEqual({ have: { [c.id]: 7 }, changed: [] });
    saveTurn("u1", c, answered(c.turns[1], { answer: "", sources: [], searchQuery: null, error: "Too slow." }));
    expect(toSend("u1")).toMatchObject({ have: { [c.id]: 7 }, changed: [{ id: c.id, turns: [{ question: "Second?", state: "failed", error: "Too slow." }] }] });
  });

  it("names the turn a late answer was asked before", () => {
    const [slow, quick] = [newTurn("Asked first?", "answer"), done("Asked second?")];
    const c = conversation([done("Start?"), slow, quick]);
    save("u1", c);
    takeIn("u1", toSend("u1"), got({ saved: { [c.id]: 7 } }));
    saveTurn("u1", c, answered(slow, { answer: "At last.", sources: [], searchQuery: null }));
    expect(toSend("u1").changed[0].turns).toMatchObject([{ id: slow.id, before: quick.id }]);
  });

  it("leaves some of a lot for the next request, but always sends something", () => {
    const long = Array.from({ length: 8 }, (_, i) => conversation([done(`Long ${i}?`, "a".repeat(KEEP.chars * 0.9))]));
    saveAll("u1", long);
    const first = toSend("u1").changed;
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(8);
    expect(JSON.stringify(first).length).toBeLessThan(500_000);
  });

  it("sends nothing the server could not read: half an emoji would hold up everything else", () => {
    const half = "\ud83c";
    save("u1", { ...conversation([{ ...done(`Party ${half}?`, `Yes ${half}`), error: half, searchQuery: half }]), lookIn: { id: "doc_1", name: `Plan ${half}.pdf` } });
    const request = JSON.stringify(toSend("u1").changed);
    expect(request).not.toMatch(/\\ud83c/i);
    expect(request).toContain("Party \ufffd?");
  });
});

/** What the server answers, apart from `parts`: nothing to report. */
function got(parts: Partial<ConversationSyncResponse>): ConversationSyncResponse {
  return { conversations: [], saved: {}, deleted: [], dropped: [], unreadable: false, more: false, request_id: "r", ...parts };
}
const keptTurn = (t: SavedTurn, extra: Partial<KeptTurn> = {}): KeptTurn => ({
  id: t.id, question: t.question, mode: t.mode, answer: t.answer, state: "done", error: null, cut_short: null, search_query: t.searchQuery, sources: [], ...extra,
});
const kept = (id: string, rev: number, turns: KeptTurn[], extra: Partial<KeptConversation> = {}): KeptConversation => ({ id, rev, at: 1_000, look_in: null, turns, ...extra });

describe("taking in what the server has", () => {
  const questions = (n = 0) => readConversations("u1")[n]?.turns.map((t) => t.question);
  /** Saved here and handed in, at version 5. */
  function handedIn(...turns: SavedTurn[]): Conversation {
    const c = conversation(turns);
    save("u1", c);
    takeIn("u1", toSend("u1"), got({ saved: { [c.id]: 5 } }));
    return c;
  }

  it("adds a conversation from another device as it was shown there", () => {
    const t = done("And pets?", "With consent, unless");
    const changed = takeIn("u1", { have: {}, changed: [] }, got({
      conversations: [kept("c-phone", 5, [keptTurn(t, { cut_short: "room", sources: [source("Pets need consent.")] })], { look_in: { id: "doc_1", name: "Lease.pdf" } })],
    }));
    expect(changed).toBe(true);
    expect(readConversations("u1")).toEqual([{
      id: "c-phone", at: 1_000, rev: 5, lookIn: { id: "doc_1", name: "Lease.pdf" },
      turns: [{ ...t, cutShort: "room", kept: true, sources: [expect.objectContaining({ text: "Pets need consent.", document_name: "Lease.pdf" })] }],
    }]);
    expect(toSend("u1")).toEqual({ have: { "c-phone": 5 }, changed: [] });
  });

  it("puts turns from both together in the server's order, and an unsent one where it was asked", () => {
    const [a, b] = [done("A?"), done("B?")];
    const c = handedIn(a, b);
    const [late, phone] = [done("Asked here, before B?"), done("Asked on the phone?")];
    window.localStorage.setItem("vf_conversations_u1", JSON.stringify({ version: 1, deleted: [], conversations: [{ ...readConversations("u1")[0], turns: [a, late, b].map((t) => (t === late ? t : { ...t, kept: true })) }] }));
    const end = done("Asked here, last?");
    saveTurn("u1", c, end);

    takeIn("u1", { have: { [c.id]: 5 }, changed: [] }, got({ conversations: [kept(c.id, 6, [keptTurn(a), keptTurn(b), keptTurn(phone)])] }));
    expect(questions()).toEqual(["A?", "Asked here, before B?", "B?", "Asked on the phone?", "Asked here, last?"]);
    expect(toSend("u1")).toMatchObject({ have: { [c.id]: 6 }, changed: [{ turns: [{ id: late.id, before: b.id }, { id: end.id, before: null }] }] });
  });

  it("keeps the passages of its own answers, which the server may not have any more", () => {
    const t = done("A?");
    const c = handedIn(t);
    takeIn("u1", { have: { [c.id]: 5 }, changed: [] }, got({ conversations: [kept(c.id, 6, [keptTurn(t), keptTurn(done("B?"))])] }));
    expect(readConversations("u1")[0].turns[0].sources[0].text).toBe("Guests may stay three weeks.");
  });

  it("does not take a question that is still waiting for an answer, here or elsewhere", () => {
    const c = handedIn(done("A?"));
    const waiting = newTurn("Being answered?", "answer");
    saveTurn("u1", c, waiting);
    takeIn("u1", { have: { [c.id]: 5 }, changed: [] }, got({ conversations: [kept(c.id, 6, [keptTurn(c.turns[0]), keptTurn(done("B?"))])] }));
    expect(readConversations("u1")[0].turns.map((t) => [t.question, t.state])).toEqual([["A?", "done"], ["B?", "done"], ["Being answered?", "asking"]]);
  });

  it("drops turns the server has let go of, handed in just now or before", () => {
    const [old, mid] = [done("Old?"), done("Mid?")];
    const c = handedIn(old);
    saveTurn("u1", c, mid);
    const sent = toSend("u1");
    takeIn("u1", sent, got({ conversations: [kept(c.id, 9, [keptTurn(done("New?"))])] }));
    expect(questions()).toEqual(["New?"]);
    expect(toSend("u1").changed).toEqual([]);
  });

  it("does not go back to an older version when two tabs asked at the same time", () => {
    const c = handedIn(done("A?"));
    const early = kept(c.id, 6, [keptTurn(c.turns[0]), keptTurn(done("B?"))]);
    const later = kept(c.id, 7, [...early.turns, keptTurn(done("C?"))]);
    takeIn("u1", { have: { [c.id]: 5 }, changed: [] }, got({ conversations: [later] }));
    expect(takeIn("u1", { have: { [c.id]: 5 }, changed: [] }, got({ conversations: [early] }))).toBe(false);
    expect(questions()).toEqual(["A?", "B?", "C?"]);
    takeIn("u1", { have: {}, changed: [] }, got({ saved: { [c.id]: 6 } }));
    expect(toSend("u1").have).toEqual({ [c.id]: 7 });
  });

  it("removes what was deleted elsewhere, for good, and does not take back what was deleted here", () => {
    const [a, b] = [handedIn(done("A?")), handedIn(done("B?"))];
    takeIn("u1", toSend("u1"), got({ deleted: [a.id] }));
    expect(readConversations("u1").map((c) => c.id)).toEqual([b.id]);
    expect(saveTurn("u1", a, done("Still here?")).deleted).toBe(true);

    deleteConversation("u1", b.id);
    takeIn("u1", { have: {}, changed: [] }, got({ conversations: [kept(b.id, 6, [keptTurn(b.turns[0])])], saved: { [b.id]: 6 } }));
    expect(readConversations("u1")).toEqual([]);
  });

  describe("when the server let a conversation go to make room", () => {
    it("lets it go too, if nothing was asked in it since", () => {
      const c = handedIn(done("A?"));
      takeIn("u1", toSend("u1"), got({ dropped: [c.id] }));
      expect(readConversations("u1")).toEqual([]);
      expect(isDeleted("u1", c.id)).toBe(false);
    });

    it("hands in all of it again, if something was", () => {
      const c = handedIn(done("A?"));
      saveTurn("u1", c, done("B?"));
      takeIn("u1", toSend("u1"), got({ dropped: [c.id] })); // told so instead of taking "B?" alone
      expect(toSend("u1")).toMatchObject({ have: {}, changed: [{ id: c.id, turns: [{ question: "A?" }, { question: "B?" }] }] });
    });

    it("keeps one whose answer is being written this moment, and hands all of it in again", () => {
      const c = handedIn(done("A?"));
      const asking = newTurn("Being answered now?", "answer");
      saveTurn("u1", c, asking);
      markWriting("u1", asking.id);
      takeIn("u1", toSend("u1"), got({ dropped: [c.id] }));
      expect(questions()).toEqual(["A?", "Being answered now?"]); // a reload still finds the question and what came before
      expect(toSend("u1")).toMatchObject({ have: {}, changed: [{ id: c.id, turns: [{ question: "A?" }] }] });
    });

    it("lets go of one whose last question was left without an answer long ago", () => {
      const c = handedIn(done("A?"));
      saveTurn("u1", c, newTurn("Asked on a page that was closed?", "answer"));
      takeIn("u1", toSend("u1"), got({ dropped: [c.id] }));
      expect(readConversations("u1")).toEqual([]);
    });

    it("takes no notice when that is said of an older version than another tab has handed in since", () => {
      const c = handedIn(done("A?"));
      const other = toSend("u1"); // another tab asks, naming version 5
      saveTurn("u1", c, done("B?"));
      takeIn("u1", toSend("u1"), got({ dropped: [c.id] })); // this tab is told first, hands all of it in again
      takeIn("u1", toSend("u1"), got({ saved: { [c.id]: 9 } }));
      expect(takeIn("u1", other, got({ dropped: [c.id] }))).toBe(false); // the other tab's answer comes last
      expect(questions()).toEqual(["A?", "B?"]);
      expect(toSend("u1")).toEqual({ have: { [c.id]: 9 }, changed: [] });
    });

    it("lets go of one that was read and had no room, but not of a turn asked meanwhile", () => {
      const c = conversation([done("A?")]);
      save("u1", c);
      const sent = toSend("u1");
      saveTurn("u1", c, done("Asked while that was under way?"));
      takeIn("u1", sent, got({ dropped: [c.id] }));
      expect(questions()).toEqual(["A?", "Asked while that was under way?"]);
      takeIn("u1", toSend("u1"), got({ dropped: [c.id] }));
      expect(readConversations("u1")).toEqual([]);
    });
  });

  it("marks as handed in only what was, not what was asked meanwhile", () => {
    const c = conversation([done("A?")]);
    save("u1", c);
    const sent = toSend("u1");
    saveTurn("u1", c, done("B?"));
    takeIn("u1", sent, got({ saved: { [c.id]: 5 } }));
    expect(toSend("u1")).toMatchObject({ have: { [c.id]: 5 }, changed: [{ turns: [{ question: "B?" }] }] });
  });

  it("writes nothing when there is nothing new, so other tabs are not woken", () => {
    handedIn(done("A?"));
    const write = vi.spyOn(window.localStorage, "setItem");
    expect(takeIn("u1", toSend("u1"), got({}))).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("leaves out what does not look like a conversation", () => {
    const odd = kept("odd", 5, [{ ...keptTurn(done("A?")), mode: "chat" as KeptTurn["mode"] }]);
    takeIn("u1", { have: {}, changed: [] }, got({ conversations: [odd, kept("fine", 5, [keptTurn(done("B?"))])] }));
    expect(readConversations("u1").map((c) => c.id)).toEqual(["fine"]);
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
