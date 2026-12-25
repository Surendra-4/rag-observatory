import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationsApi } from "@/lib/api";
import { deleteAllConversations, deleteConversation, forgetConversations, newTurn, answered, onlyHere, readConversations, saveTurn, takeIn, toSend, type Conversation } from "@/lib/ask/conversations";
import { bringTogether, deleteFromAccount } from "@/lib/ask/sync";
import { AccountServer, signInAs } from "../setup/accountServer";

const always = () => true;
const nothing = () => {};
let made = 0;

/** Ask and answer in `c`, or in a new conversation. */
function asked(question: string, c: Conversation = { id: `c-${++made}`, at: 0, lookIn: null, turns: [] }): Conversation {
  vi.advanceTimersByTime(1);
  return saveTurn("ann", c, answered({ ...newTurn(question, "answer"), id: `t-${++made}` }, { answer: "Yes.", sources: [], searchQuery: null })).conversation!;
}

/** Use another browser. Only one is in use at a time; what the others keep waits. */
const browsers: Record<string, string | null> = {};
let inUse = "laptop";
function on(name: string): void {
  const key = "rag_conversations_ann";
  browsers[inUse] = window.localStorage.getItem(key);
  inUse = name;
  if (browsers[name]) window.localStorage.setItem(key, browsers[name]);
  else window.localStorage.removeItem(key);
}
const questions = () => readConversations("ann").map((c) => c.turns.map((t) => t.question));

let server: AccountServer;
beforeEach(() => {
  window.localStorage.clear();
  forgetConversations("ann"); // what the page itself still held
  for (const name of Object.keys(browsers)) delete browsers[name];
  inUse = "laptop";
  vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z"), toFake: ["Date"] });
  signInAs("ann");
  server = new AccountServer();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("bringing this browser and the account together", () => {
  it("hands in and takes in until both have the same", async () => {
    const c = asked("Asked on the laptop?");
    await bringTogether("ann", always, nothing);
    on("phone");
    asked("Asked on the phone?");
    const changed = vi.fn();
    expect(await bringTogether("ann", always, changed)).toBeNull();
    expect(changed).toHaveBeenCalled();
    expect(questions()).toEqual([["Asked on the phone?"], ["Asked on the laptop?"]]);

    asked("And then?", c);
    await bringTogether("ann", always, nothing);
    on("laptop");
    await bringTogether("ann", always, nothing);
    expect(questions()).toEqual([["Asked on the laptop?", "And then?"], ["Asked on the phone?"]]);
    expect(server.questions("ann")).toEqual(questions());
  });

  it("asks once more only while there is something left to exchange", async () => {
    asked("A?");
    await bringTogether("ann", always, nothing);
    expect(server.asked).toHaveLength(1);

    const long = "a".repeat(90_000);
    for (let i = 0; i < 8; i++) {
      const c: Conversation = { id: `long-${i}`, at: 0, lookIn: null, turns: [] };
      saveTurn("ann", c, answered(newTurn(`Long ${i}?`, "answer"), { answer: long, sources: [], searchQuery: null }));
    }
    await bringTogether("ann", always, nothing);
    expect(server.asked.length).toBe(3); // the eight went in two requests
    expect(server.questions("ann")).toHaveLength(9);

    on("phone");
    server.perAnswer = 4;
    await bringTogether("ann", always, nothing);
    expect(questions()).toHaveLength(9); // and came in three answers
    expect(server.asked).toHaveLength(6);
  });

  it("gives up on an answer that changes nothing, instead of asking for good", async () => {
    asked("A?");
    const ask = vi.spyOn(conversationsApi, "syncConversations").mockResolvedValue({
      conversations: [], saved: {}, deleted: [], dropped: [], unreadable: true, more: true, request_id: "r",
    });
    expect(await bringTogether("ann", always, nothing)).toBe("unreadable");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("deletes on the server what was deleted here while it was being handed in", async () => {
    const c = asked("Secret?");
    const release = server.hold();
    const under = bringTogether("ann", always, nothing);
    deleteConversation("ann", c.id); // another tab's delete got there first and found nothing
    release();
    await under;
    await bringTogether("ann", always, nothing);
    expect(questions()).toEqual([]);
    expect(server.questions("ann")).toEqual([]);
  });

  it("never sends one account's conversations, or a delete, under another's session", async () => {
    asked("Ann's own?");
    signInAs("bob"); // in another tab, while this page still shows Ann's
    expect(await bringTogether("ann", always, nothing)).toBeNull();
    await expect(deleteFromAccount("ann")).rejects.toThrow();
    await expect(deleteFromAccount("ann", "c-1")).rejects.toThrow();
    expect(server.asked).toEqual([]);
    expect(conversationsApi.deleteAllConversations).not.toHaveBeenCalled();
    expect(conversationsApi.deleteConversation).not.toHaveBeenCalled();
  });

  it("writes nothing once it is not wanted any more", async () => {
    asked("Asked on the laptop?");
    await bringTogether("ann", always, nothing);
    on("phone");
    let wanted = true;
    const release = server.hold();
    const under = bringTogether("ann", () => wanted, nothing);
    wanted = false; // signed out meanwhile
    release();
    await under;
    expect(window.localStorage.getItem("rag_conversations_ann")).toBeNull();
  });

  it("hands in what the browser refused to store, from the page, and brings it back to a page that has nothing", async () => {
    const refusal = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
    const c = asked("Asked where nothing is stored?");
    asked("And then?", c);
    expect(onlyHere("ann")).toEqual([c.id]);
    await bringTogether("ann", always, nothing);
    expect(server.questions("ann")).toEqual([["Asked where nothing is stored?", "And then?"]]);
    expect(onlyHere("ann")).toEqual([]); // the account has it
    expect(window.localStorage.getItem("rag_conversations_ann")).toBeNull();

    // The next visit, in the same browser: the page starts with nothing and gets all of it.
    forgetConversations("ann");
    expect(questions()).toEqual([]);
    await bringTogether("ann", always, nothing);
    expect(questions()).toEqual([["Asked where nothing is stored?", "And then?"]]);
    refusal.mockRestore();
  });

  it("says when the server cannot be asked", async () => {
    server.down = true;
    await expect(bringTogether("ann", always, nothing)).rejects.toThrow("Network error");
  });
});

/** The same numbers every time for one `seed`, so that a failure can be repeated. */
function numbers(seed: number): (below: number) => number {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

describe("three devices doing anything in any order", () => {
  const devices = ["laptop", "phone", "tablet"];

  it.each(Array.from({ length: 150 }, (_, i) => i + 1))("end up with the same, and lose nothing that was not deleted (%i)", async (seed) => {
    const below = numbers(seed);
    const answeredTurns: Array<{ conversation: string; question: string }> = [];
    const deleted = new Set<string>();
    /** Requests under way, each from one device, some not dealt with yet. */
    const under: Array<{ device: string; sent: ReturnType<typeof toSend>; got?: Awaited<ReturnType<typeof conversationsApi.syncConversations>> }> = [];
    /** Questions waiting for an answer, on the device that asked them. */
    const waiting: Array<{ device: string; c: Conversation; turn: ReturnType<typeof newTurn> }> = [];

    for (let step = 0; step < 60; step++) {
      vi.advanceTimersByTime(1);
      on(devices[below(3)]);
      const here = readConversations("ann");
      const what = below(10);
      if (what < 3) {
        const c = here.length && below(3) ? here[below(here.length)] : { id: `s${seed}-${step}`, at: 0, lookIn: null, turns: [] };
        const turn = { ...newTurn(`${inUse} ${step}`, "answer"), id: `t${seed}-${step}` };
        const kept = saveTurn("ann", c, turn).conversation;
        if (kept) waiting.push({ device: inUse, c: kept, turn });
      } else if (what < 6 && waiting.length) {
        const [{ device, c, turn }] = waiting.splice(below(waiting.length), 1);
        on(device);
        const result = saveTurn("ann", c, answered(turn, { answer: "Yes.", sources: [], searchQuery: null }));
        if (!result.deleted) answeredTurns.push({ conversation: c.id, question: turn.question });
      } else if (what === 6) {
        under.push({ device: inUse, sent: toSend("ann") });
      } else if (what === 7 && under.length) {
        const one = under[below(under.length)];
        one.got ??= await conversationsApi.syncConversations(one.sent);
      } else if (what === 8 && under.some((u) => u.got)) {
        const one = under.splice(under.findIndex((u) => u.got), 1)[0];
        on(one.device);
        takeIn("ann", one.sent, one.got!);
      } else if (what === 9 && here.length && !below(3)) {
        if (below(4)) {
          const { id } = here[below(here.length)];
          await deleteFromAccount("ann", id);
          deleteConversation("ann", id);
          deleted.add(id);
        } else {
          for (const [device, stored] of Object.entries({ ...browsers, [inUse]: window.localStorage.getItem("rag_conversations_ann") })) {
            // Whatever is on the server by now goes, and what this device holds.
            const all = stored ? (JSON.parse(stored).conversations as Conversation[]) : [];
            all.filter((c) => device === inUse || c.rev !== undefined).forEach((c) => deleted.add(c.id));
          }
          under.filter((u) => u.got).forEach((u) => Object.keys(u.got!.saved).forEach((id) => deleted.add(id)));
          await deleteFromAccount("ann");
          deleteAllConversations("ann");
        }
      }
    }

    for (const { device, c, turn } of waiting) {
      vi.advanceTimersByTime(1);
      on(device);
      if (!saveTurn("ann", c, answered(turn, { answer: "Yes.", sources: [], searchQuery: null })).deleted) answeredTurns.push({ conversation: c.id, question: turn.question });
    }
    for (let round = 0; round < 2; round++) for (const device of devices) {
      on(device);
      await bringTogether("ann", always, nothing);
    }

    const everywhere = devices.map((device) => { on(device); return questions(); });
    expect(everywhere[1]).toEqual(everywhere[0]);
    expect(everywhere[2]).toEqual(everywhere[0]);
    expect(server.questions("ann")).toEqual(everywhere[0]);
    expect(readConversations("ann").filter((c) => deleted.has(c.id))).toEqual([]);
    const all = everywhere[0].flat();
    expect(answeredTurns.filter((t) => !deleted.has(t.conversation) && !all.includes(t.question))).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });
});
