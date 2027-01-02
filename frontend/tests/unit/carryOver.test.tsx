import { renderHook } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "font" }) }));
vi.mock("@/components/layout/AppFrame", () => ({ AppFrame: () => null }));
vi.mock("@/components/layout/PreviewNotice", () => ({ PreviewNotice: () => null }));

import RootLayout from "@/app/layout";
import { guideKey } from "@/components/learn/progress";
import { resolveBaseUrl } from "@/lib/api/client";
import { PENDING_QUESTION } from "@/lib/ask/pendingQuestion";
import { beingWritten, deleteAllConversations, deleteConversation, forgetConversations, openHere, readConversations } from "@/lib/ask/conversations";
import { readWaitingSignup } from "@/lib/auth/waitingSignup";
import { useTheme } from "@/lib/hooks/useTheme";
import { seenKey } from "@/lib/uploads/manager";
import { codeIn } from "../setup/appCode";

type Area = "localStorage" | "sessionStorage";

/** Every name the app has kept something under, and the one it keeps it under now. After some comes an account, or a page. */
const NAMES: [Area, old: string, now: string][] = [
  ["localStorage", "vfr_access_token", "rag_access_token"],
  ["localStorage", "vfr_theme", "rag_theme"],
  ["localStorage", "vfr_api_base_url", "rag_api_base_url"],
  ["localStorage", "vfr_uploads_seen:ann", "rag_uploads_seen:ann"],
  ["localStorage", "vf_conversations_ann", "rag_conversations_ann"],
  ["localStorage", "vf_writing_ann", "rag_writing_ann"],
  ["localStorage", "vf_steps_file", "rag_steps_file"],
  ["localStorage", "vf_answer_steps", "rag_answer_steps"],
  ["localStorage", "vf_lab_guide_ann", "rag_lab_guide_ann"],
  ["sessionStorage", "vf_open_conversation_ann", "rag_open_conversation_ann"],
  ["sessionStorage", "vf_pending_question", "rag_pending_question"],
  ["sessionStorage", "vf_waiting_signup", "rag_waiting_signup"],
];
const [LOCAL, OF_A_TAB] = [NAMES.filter(([area]) => area === "localStorage"), NAMES.filter(([area]) => area === "sessionStorage")];

/** What Ann is signed in with. */
const ANNS = ["what", "ann", "has"].join("-");
const NOW = Date.UTC(2026, 11, 25, 12);
const DAY = 24 * 60 * 60 * 1000;
/** Says that the old names were copied, and when. */
const COPIED = { rag_carried_over: String(NOW) };

/** The script at the head of every page, as a browser gets it: text, with nothing around it. */
const [, START] = renderToStaticMarkup(<RootLayout>{null}</RootLayout>).match(/<script>([\s\S]+?)<\/script>/)!;

/** A page of the site opens, or is loaded again. Returns where its first script sends the person, if anywhere. */
function open(address = "/ask"): string[] {
  const { origin, pathname, search, hash } = new URL(address, "https://app.example");
  const replace = vi.fn<(to: string | URL) => void>();
  new Function("location", START)({ origin, pathname, search, hash, replace });
  return replace.mock.calls.map(([to]) => String(to));
}

const namesIn = (storage: Storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!);
const kept = (area: Area) => Object.fromEntries(namesIn(window[area]).map((name) => [name, window[area].getItem(name)]));
const keep = (what: Record<string, string>, area: Area = "localStorage") => Object.entries(what).forEach(([name, value]) => window[area].setItem(name, value));

/** From here on this browser has room for what it holds now, and `spare` characters more. */
function fillUp(spare: number) {
  const storage = window.localStorage;
  const real = storage.setItem;
  const size = () => namesIn(storage).reduce((sum, name) => sum + name.length + storage.getItem(name)!.length, 0);
  const most = size() + spare;
  vi.spyOn(storage, "setItem").mockImplementation((name, value) => {
    const was = storage.getItem(name);
    if (size() - (was === null ? 0 : name.length + was.length) + name.length + value.length > most) {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    }
    real(name, value);
  });
}

function block(...areas: Area[]) {
  const was = areas.map((area) => [area, Object.getOwnPropertyDescriptor(window, area)!] as const);
  const get = () => { throw new DOMException("Access is denied.", "SecurityError"); };
  areas.forEach((area) => Object.defineProperty(window, area, { configurable: true, get }));
  return () => was.forEach(([area, own]) => Object.defineProperty(window, area, own));
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-signed-in");
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("what a browser kept under the names from before", () => {
  it.each(LOCAL)("%s: %s is under %s too from then on", (area, old, now) => {
    keep({ [old]: "what was kept" }, area);
    open();
    expect(kept(area)).toEqual({ [old]: "what was kept", [now]: "what was kept", ...COPIED });
  });

  it.each(OF_A_TAB)("%s: %s is under %s from then on, and nowhere else: no other tab can read it", (area, old, now) => {
    keep({ [old]: "what was kept" }, area);
    open();
    expect(kept(area)).toEqual({ [now]: "what was kept" });
  });

  it.each(NAMES)("%s: %s gives way to a newer %s", (area, old, now) => {
    keep({ [old]: "from before", [now]: "newer" }, area);
    open();
    expect(kept(area)[now]).toBe("newer");
  });

  it("is under names the code reads", () => {
    const code = codeIn("src/lib", "carryOver") + codeIn("src/components", "PrivacyPage");
    const unread = NAMES.map(([, , now]) => now.replace(/(ann|file)$/, "")).filter((name) => !new RegExp(`["'\`]${name}\\b|["'\`]${name}\\$`).test(code));
    expect(unread).toEqual([]);
  });

  it("leaves the person signed in, with their theme, conversations and progress", async () => {
    const turn = { id: "t1", question: "Which night?", mode: "answer", answer: "Tuesday [1].", sources: [], searchQuery: null, state: "done" };
    keep({
      vfr_access_token: ANNS, vfr_theme: "dark", vfr_api_base_url: "https://mine.example/", "vfr_uploads_seen:ann": '["job_1"]',
      vf_conversations_ann: JSON.stringify({ version: 1, deleted: [], conversations: [{ id: "c1", at: 1, lookIn: null, turns: [turn] }] }),
      vf_writing_ann: JSON.stringify({ t2: Date.now() }), vf_lab_guide_ann: '{"done":["first"]}',
    });
    keep({
      vf_open_conversation_ann: "c1", vf_pending_question: "And pets?",
      vf_waiting_signup: JSON.stringify({ id: "s1", email: "ann@example.com", until: Date.now() + 60_000 }),
    }, "sessionStorage");
    open();

    vi.resetModules(); // the token is read once, when the page starts
    const { getToken } = await import("@/lib/auth/token");
    expect(getToken()).toBe(ANNS);
    expect(renderHook(() => useTheme()).result.current.theme).toBe("dark");
    expect(resolveBaseUrl()).toBe("https://mine.example");
    expect(readConversations("ann").map((c) => c.turns[0].answer)).toEqual(["Tuesday [1]."]);
    expect(beingWritten("ann", "t2")).toBe(true);
    expect(window.localStorage.getItem(seenKey("ann"))).toBe('["job_1"]');
    expect(window.localStorage.getItem(guideKey("ann"))).toBe('{"done":["first"]}');
    expect(openHere("ann")).toBe("c1");
    expect(window.sessionStorage.getItem(PENDING_QUESTION)).toBe("And pets?");
    expect(readWaitingSignup()).toMatchObject({ id: "s1", email: "ann@example.com" });
  });

  it("stays with its own account, and what is not the app's is left alone", () => {
    keep({ vf_conversations_ann: "ann's", vf_conversations_bob: "bob's", other_app: "theirs" });
    open();
    expect(kept("localStorage")).toEqual({
      vf_conversations_ann: "ann's", vf_conversations_bob: "bob's", rag_conversations_ann: "ann's", rag_conversations_bob: "bob's", other_app: "theirs", ...COPIED,
    });
  });

  it("goes if nothing has read it for a long time", () => {
    keep({ vf_recent_ann: '["How long can guests stay?"]' });
    open();
    expect(kept("localStorage")).toEqual(COPIED);
  });
});

describe("carrying it over", () => {
  it("takes nothing from a tab that was open before, which hears of no change to what it uses", () => {
    const before = { vfr_access_token: ANNS, vf_conversations_ann: "ann's", vf_writing_ann: "an answer on its way", vfr_theme: "dark" };
    keep(before);
    const changes = [vi.spyOn(window.localStorage, "setItem"), vi.spyOn(window.localStorage, "removeItem")];
    open();
    open("/files");
    expect(changes.flatMap(({ mock }) => mock.calls.map(([name]) => name)).filter((name) => !name.startsWith("rag_"))).toEqual([]);
    expect(kept("localStorage")).toMatchObject(before);
  });

  it("leaves everything where the code from before looks for it, should the site go back to that", () => {
    const before = Object.fromEntries(LOCAL.map(([, old]) => [old, `kept under ${old}`]));
    keep(before);
    open();
    keep({ rag_theme: "light" }); // chosen on this version
    open();
    expect(kept("localStorage")).toMatchObject(before);
    // And back again: what this version kept is still its own.
    expect(kept("localStorage")).toMatchObject({ rag_theme: "light", rag_conversations_ann: "kept under vf_conversations_ann" });
  });

  it("ends after eight days, when the sign-in of a tab from before has run out: the old names go, and are not copied again", () => {
    keep({ vfr_access_token: ANNS, vf_conversations_ann: "ann's", vf_recent_ann: "x", other_app: "theirs" });
    open();
    vi.setSystemTime(NOW + 8 * DAY - 1);
    open();
    expect(kept("localStorage")).toMatchObject({ vfr_access_token: ANNS, vf_conversations_ann: "ann's" });
    window.localStorage.removeItem("rag_conversations_ann");
    vi.setSystemTime(NOW + 8 * DAY);
    open();
    expect(kept("localStorage")).toEqual({ rag_access_token: ANNS, other_app: "theirs" });
  });

  it("ends with a sign-out: the next page signs nobody in, and no conversation stays behind", async () => {
    const [ann, bob] = ["ann", "bob"].map((sub) => `h.${btoa(JSON.stringify({ sub }))}.s`);
    vi.resetModules();
    const { setToken } = await import("@/lib/auth/token");
    keep({ vfr_access_token: ann, vf_conversations_ann: "ann's", vf_lab_guide_ann: "x" });
    open();
    forgetConversations("ann");
    setToken(null);
    open();
    expect(kept("localStorage")).toEqual({ rag_lab_guide_ann: "x", rag_signed_in_here: "yes" }); // that someone has, and nothing of who

    // In a tab from before someone else has signed in since. That is not ended by it.
    vi.resetModules();
    const again = await import("@/lib/auth/token");
    keep({ vfr_access_token: ann });
    open();
    keep({ vfr_access_token: bob, vf_conversations_bob: "bob's" });
    again.setToken(null);
    expect(kept("localStorage")).toMatchObject({ vfr_access_token: bob, vf_conversations_bob: "bob's" });
    expect(window.localStorage.getItem("rag_access_token")).toBeNull();
  });

  it("does not keep the words of a conversation that is deleted, and leaves the rest of the old list to its tab", () => {
    const talk = (id: string) => ({ id, at: 1, lookIn: null, turns: [{ id: `${id}-1`, question: `About ${id}?`, mode: "answer", answer: "Yes.", sources: [], searchQuery: null, state: "done" }] });
    keep({ vf_conversations_ann: JSON.stringify({ version: 1, deleted: ["c0"], conversations: [talk("c1"), talk("c2")] }) });
    open();
    deleteConversation("ann", "c1");
    expect(JSON.parse(kept("localStorage").vf_conversations_ann!)).toEqual({ version: 1, deleted: ["c1", "c0"], conversations: [talk("c2")] });
    deleteAllConversations("ann");
    expect(kept("localStorage").vf_conversations_ann).not.toContain("About");
  });

  it("is done once: the next page changes nothing, so no other tab hears of it", () => {
    keep({ vfr_access_token: ANNS, vf_conversations_ann: "ann's" });
    open();
    const changes = [vi.spyOn(window.localStorage, "setItem"), vi.spyOn(window.localStorage, "removeItem")];
    open();
    for (const change of changes) expect(change).not.toHaveBeenCalled();
  });

  it("brings nothing back that was removed since", async () => {
    keep({ vfr_access_token: ANNS, vf_conversations_ann: JSON.stringify({ version: 1, deleted: [], conversations: [] }) });
    open();
    deleteAllConversations("ann");
    keep({ vf_conversations_ann: "written by a tab that still runs the code from before" });
    open();
    expect(readConversations("ann")).toEqual([]);

    vi.resetModules();
    const { setToken } = await import("@/lib/auth/token");
    forgetConversations("ann");
    setToken(null);
    open();
    expect(kept("localStorage")).toEqual({ rag_signed_in_here: "yes" }); // written at the sign-out, not carried over
  });

  it("moves the conversations where there is no room for them twice, and copies the token all the same", () => {
    keep({ vf_conversations_ann: "a long list ".repeat(50), vfr_access_token: ANNS });
    fillUp(60);
    open();
    expect(kept("localStorage")).toEqual({ rag_conversations_ann: "a long list ".repeat(50), vfr_access_token: ANNS, rag_access_token: ANNS, ...COPIED });
  });

  it("loses nothing where there is no room at all, and does the rest", () => {
    keep({ vf_conversations_ann: "a list", vfr_access_token: ANNS });
    fillUp(0);
    open();
    expect(kept("localStorage")).toEqual({ vf_conversations_ann: "a list", rag_access_token: ANNS });

    vi.restoreAllMocks();
    open();
    expect(kept("localStorage")).toMatchObject({ rag_conversations_ann: "a list", rag_access_token: ANNS });
  });

  it("breaks nothing where the browser stores nothing, and does what it can where only a part is blocked", () => {
    const unblock = block("localStorage", "sessionStorage");
    try {
      expect(() => open()).not.toThrow();
    } finally {
      unblock();
    }
    keep({ vf_pending_question: "And pets?" }, "sessionStorage");
    const unblockLocal = block("localStorage");
    try {
      open();
    } finally {
      unblockLocal();
    }
    expect(kept("sessionStorage")).toEqual({ rag_pending_question: "And pets?" });
  });
});

describe("the first page of a browser that has only the names from before", () => {
  it("is drawn in the theme that was chosen", () => {
    keep({ vfr_theme: "dark" });
    open();
    expect(document.documentElement).toHaveClass("dark");
  });

  it("is the home page for someone who is signed in too: nobody is sent on, and the sign-in is carried over", () => {
    expect(open("/")).toEqual([]);
    keep({ vfr_access_token: ANNS });
    expect(open("/")).toEqual([]);
    expect(kept("localStorage")).toMatchObject({ rag_access_token: ANNS });
    expect(open("/")).toEqual([]);
    expect(open("/#how")).toEqual([]);
  });
});

it("a page is marked before it is drawn where the browser holds a sign-in, and nowhere else", () => {
  open("/learn");
  expect(document.documentElement).not.toHaveAttribute("data-signed-in");
  keep({ vfr_access_token: ANNS }); // under its old name too
  open("/learn");
  expect(document.documentElement).toHaveAttribute("data-signed-in");
});

// So the header's end is that of a member from the start, and the rooms beside it do not move when the account is open.
it("a page is marked so too where it is the answer of a sign-in with Google or GitHub, which the browser does not hold yet", () => {
  for (const address of ["/auth/callback", "/login#access_token=x", "/learn#access_token=x"]) open(address);
  expect(document.documentElement).not.toHaveAttribute("data-signed-in");
  open(`/auth/callback#access_token=${ANNS}&tab=a`);
  expect(document.documentElement).toHaveAttribute("data-signed-in");
});

describe("a tab that still ran the code from before, sent to the sign-in page when its own sign-in ended", () => {
  const signIn = (next: string) => `/login?next=${encodeURIComponent(next)}`;

  it("goes back to the page it was on", () => {
    keep({ rag_access_token: ANNS });
    expect(open(signIn("/files/doc_1?tab=text#passage"))).toEqual(["https://app.example/files/doc_1?tab=text#passage"]);
  });

  it("stays there if nobody is signed in, and so does whoever opens that page without having been sent", () => {
    expect(open(signIn("/files"))).toEqual([]);
    keep({ rag_access_token: ANNS });
    expect([open("/login"), open("/login?error=access_denied"), open("/signup?next=%2Ffiles")]).toEqual([[], [], []]);
  });

  it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "javascript:alert(1)", "https://"])("is not sent to %j", (next) => {
    keep({ rag_access_token: ANNS });
    expect(open(signIn(next))).toEqual([]);
  });
});
