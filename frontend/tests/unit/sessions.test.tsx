import * as React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "@/lib/auth/AuthContext";
import { newId, newTurn, readConversations, saveTurn } from "@/lib/ask/conversations";
import { getToken, setToken } from "@/lib/auth/token";

const USER = { id: "u", email: "u@example.com", name: "Sam", provider: "local", email_verified: false, is_admin: false, has_password: true };

type Call = { path: string; method: string; auth: string | null; body: unknown };
let calls: Call[];
let routes: Record<string, () => Response>;

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  window.localStorage.clear();
  calls = [];
  routes = { "/api/v1/auth/me": () => reply(200, { user: USER, request_id: "r" }) };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ path, method: init.method ?? "GET", auth: headers.Authorization ?? null, body: init.body ? JSON.parse(String(init.body)) : null });
    return (routes[path] ?? (() => reply(404, { code: "not_found", message: "Not found" })))();
  }));
  setToken("old-token");
});

afterEach(() => {
  cleanup(); // first, or a page still open would hear the token go
  vi.unstubAllGlobals();
  setToken(null);
});

/** A token shaped like the server's, for the account `sub`, running out `seconds` from now. Unsigned: only the server checks that. */
function tokenFor(sub: string, seconds = 3600, mark = "a"): string {
  const part = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${part({ alg: "HS256" })}.${part({ sub, exp: Math.floor(Date.now() / 1000) + seconds, jti: mark })}.sig`;
}

/** What this tab hears when another tab of the same site stores or removes the token. */
function anotherTab(token: string | null) {
  if (token === null) window.localStorage.removeItem("rag_access_token");
  else window.localStorage.setItem("rag_access_token", token);
  window.dispatchEvent(new StorageEvent("storage", { key: "rag_access_token", newValue: token }));
}

/** One saved conversation for `userId`, as the Ask page would have left it. */
function keep(userId: string) {
  const turn = newTurn("Which night?", "answer");
  saveTurn(userId, { id: newId(), at: 1, lookIn: null, turns: [turn] }, turn);
}

let auth: ReturnType<typeof useAuth>;

function Probe() {
  auth = useAuth();
  return <p>{auth.status}</p>;
}

/** The page, once the server has said whose it is. */
async function open(status: typeof auth.status) {
  await act(async () => { render(<AuthProvider><Probe /></AuthProvider>); });
  expect(screen.getByText(status)).toBeInTheDocument();
}

const signedIn = () => open("authenticated");

describe("signing out", () => {
  it("tells the server which session to end before forgetting it", async () => {
    routes["/api/v1/auth/logout"] = () => reply(200, { message: "Signed out." });
    await signedIn();
    act(() => auth.logout());
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/logout", method: "POST", auth: "Bearer old-token" });
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
  });

  it.each([
    ["it cannot be reached", () => { throw new TypeError("Failed to fetch"); }, /Couldn’t reach the server/],
    ["it fails", () => reply(500, { code: "internal_error", message: "Something went wrong on the server." }), /^Something went wrong on the server\.$/],
  ])("says that the server still has the session when %s, and can end it afterwards", async (_, answer, why) => {
    routes["/api/v1/auth/logout"] = answer as () => Response;
    await signedIn();
    expect(auth.stillOpen).toBeNull();
    await act(async () => auth.logout());
    // Gone from here all the same: they may be leaving a computer that is not theirs.
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(auth.stillOpen?.why.message).toMatch(why);
    await act(async () => auth.stillOpen?.end());
    expect(auth.stillOpen?.why.message).toMatch(why);
    routes["/api/v1/auth/logout"] = () => reply(200, { message: "Signed out." });
    await act(async () => auth.stillOpen?.end());
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/logout", method: "POST", auth: "Bearer old-token" });
    expect(auth.stillOpen).toBeNull();
  });

  it("signs out everywhere, then forgets this session too", async () => {
    routes["/api/v1/auth/sessions/end-all"] = () => reply(200, { message: "Signed out on every device." });
    await signedIn();
    await act(() => auth.signOutEverywhere());
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/sessions/end-all", method: "POST", auth: "Bearer old-token" });
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
  });

  it("forgets the conversations kept in this browser, and only this account's", async () => {
    routes["/api/v1/auth/logout"] = () => reply(200, { message: "Signed out." });
    routes["/api/v1/auth/sessions/end-all"] = () => reply(200, { message: "Signed out on every device." });
    keep("u");
    keep("someone-else");
    await signedIn();
    act(() => auth.logout());
    expect(readConversations("u")).toEqual([]);
    expect(readConversations("someone-else")).toHaveLength(1);
  });

  it("forgets them when signing out everywhere too", async () => {
    routes["/api/v1/auth/sessions/end-all"] = () => reply(200, { message: "Signed out on every device." });
    keep("u");
    await signedIn();
    await act(() => auth.signOutEverywhere());
    expect(readConversations("u")).toEqual([]);
  });

  it("takes the screen down at once when another tab signs in as someone else, before anything can run under their token", async () => {
    setToken(tokenFor("u"));
    await signedIn();
    let answer!: (r: Response) => void;
    routes["/api/v1/auth/me"] = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
    act(() => anotherTab(tokenFor("v")));
    // Not "authenticated" with the old account still on screen while the server is asked who this is.
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(auth.user).toBeNull();
    await act(async () => answer(reply(200, { user: { ...USER, id: "v", name: "Robin" }, request_id: "r" })));
    expect(screen.getByText("authenticated")).toBeInTheDocument();
    expect(auth.user?.name).toBe("Robin");
  });

  it("keeps the screen when another tab only changed this account's password", async () => {
    setToken(tokenFor("u", 3600, "before"));
    await signedIn();
    const changed = tokenFor("u", 3600, "after");
    await act(async () => anotherTab(changed));
    expect(screen.getByText("authenticated")).toBeInTheDocument(); // never left
    expect(getToken()).toBe(changed);
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/me", auth: `Bearer ${changed}` });
  });

  it("forgets the conversations when the session was ended from elsewhere, but keeps them when it only ran out", async () => {
    const refused = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    // Ended on purpose (sign out everywhere on another device, a changed password): the token had time left.
    setToken(tokenFor("u"));
    keep("u");
    await signedIn();
    routes["/api/v1/auth/me"] = refused;
    await act(() => auth.adoptToken(getToken()!));
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(readConversations("u")).toEqual([]);
  });

  it("keeps the conversations of a session that simply ran out, for when its owner signs in again", async () => {
    setToken(tokenFor("u", -60));
    keep("u");
    routes["/api/v1/auth/me"] = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    await open("anonymous");
    expect(getToken()).toBeNull();
    expect(readConversations("u")).toHaveLength(1);
  });

  it("does not sign anyone out because the server stumbled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      routes["/api/v1/auth/me"] = () => reply(503, { code: "service_unavailable", message: "Try again." });
      await open("loading");
      expect(calls.map((c) => c.path)).toEqual(["/api/v1/auth/me"]);
      expect(getToken()).toBe("old-token"); // still signed in, as far as anyone knows
      expect(auth.noAnswer?.message).toBe("Try again."); // for the page that waits to say
      routes["/api/v1/auth/me"] = () => reply(200, { user: USER, request_id: "r" });
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText("authenticated")).toBeInTheDocument();
      expect(auth.noAnswer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows another tab: signed out there is signed out here, and another account there is loaded here", async () => {
    await signedIn();
    routes["/api/v1/auth/me"] = () => reply(200, { user: { ...USER, id: "v", name: "Robin" }, request_id: "r" });
    await act(async () => {
      window.localStorage.setItem("rag_access_token", "robins-token");
      window.dispatchEvent(new StorageEvent("storage", { key: "rag_access_token", newValue: "robins-token" }));
    });
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/me", auth: "Bearer robins-token" });
    expect(auth.user?.name).toBe("Robin");

    act(() => {
      window.localStorage.removeItem("rag_access_token");
      window.dispatchEvent(new StorageEvent("storage", { key: "rag_access_token", newValue: null }));
    });
    expect(screen.getByText("anonymous")).toBeInTheDocument();
  });

  it("stays signed in when signing out everywhere fails", async () => {
    routes["/api/v1/auth/sessions/end-all"] = () => reply(503, { code: "service_unavailable", message: "Try again." });
    await signedIn();
    await act(() => expect(auth.signOutEverywhere()).rejects.toThrow("Try again."));
    expect(getToken()).toBe("old-token");
    expect(screen.getByText("authenticated")).toBeInTheDocument();
  });
});

describe("deleting the account", () => {
  const DELETE = "/api/v1/auth/delete";
  const typed = ["made", "up", "word"].join("-");
  const deleted = () => reply(200, { message: "Your account was deleted.", request_id: "r" });

  it("asks the server, then forgets the session and what this browser kept of the account", async () => {
    routes[DELETE] = deleted;
    keep("u");
    keep("a-housemate");
    await signedIn();
    expect(auth.accountDeleted).toBe(false);
    await act(() => auth.deleteAccount({ password: typed }));
    expect(calls.at(-1)).toMatchObject({ path: DELETE, method: "POST", auth: "Bearer old-token", body: { password: typed } });
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(auth.accountDeleted).toBe(true);
    expect(readConversations("u")).toEqual([]);
    expect(readConversations("a-housemate")).toHaveLength(1);
  });

  it("keeps how many stored indexes may still hold some of its text", async () => {
    routes[DELETE] = () => reply(200, { message: "Your account was deleted.", not_cleaned: 2, request_id: "r" });
    await signedIn();
    expect(auth.notCleaned).toBe(0);
    await act(() => auth.deleteAccount({ password: typed }));
    expect([auth.accountDeleted, auth.notCleaned]).toEqual([true, 2]);
  });

  it("keeps everything when the password is wrong", async () => {
    routes[DELETE] = () => reply(401, { code: "invalid_credentials", message: "That is not your current password." });
    keep("u");
    await signedIn();
    await act(() => expect(auth.deleteAccount({ password: typed })).rejects.toThrow("That is not your current password."));
    expect(getToken()).toBe("old-token");
    expect(screen.getByText("authenticated")).toBeInTheDocument();
    expect(auth.accountDeleted).toBe(false);
    expect(readConversations("u")).toHaveLength(1);
  });

  it("does not take another request's refusal for a sign-out while the answer is on its way", async () => {
    let answer!: (r: Response) => void;
    routes[DELETE] = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
    await signedIn();
    let done!: Promise<void>;
    act(() => { done = auth.deleteAccount({ password: typed }); });
    // The account is gone on the server, which now refuses everything else this page asks.
    routes["/api/v1/auth/me"] = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    await act(() => auth.adoptToken(getToken()!));
    expect(screen.getByText("authenticated")).toBeInTheDocument(); // or the page would be off to the sign-in form
    await act(async () => { answer(deleted()); await done; });
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(auth.accountDeleted).toBe(true);
  });

  it("goes back to sign in when the session itself is over, as it does for any other request", async () => {
    setToken(tokenFor("u"));
    keep("u");
    routes[DELETE] = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    await signedIn();
    await act(() => expect(auth.deleteAccount({ password: typed })).rejects.toThrow());
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(auth.accountDeleted).toBe(false);
    expect(readConversations("u")).toEqual([]); // ended on purpose from elsewhere
  });

  it("leaves someone signed in who signed in from another tab meanwhile", async () => {
    let answer!: (r: Response) => void;
    routes[DELETE] = () => new Promise<Response>((resolve) => { answer = resolve; }) as unknown as Response;
    setToken(tokenFor("u"));
    await signedIn();
    let done!: Promise<void>;
    act(() => { done = auth.deleteAccount({ password: typed }); });
    const theirs = tokenFor("v");
    routes["/api/v1/auth/me"] = () => reply(200, { user: { ...USER, id: "v", name: "Robin" }, request_id: "r" });
    await act(async () => anotherTab(theirs));
    await act(async () => { answer(deleted()); await done; });
    expect(getToken()).toBe(theirs);
    expect(auth.user?.name).toBe("Robin");
    expect(auth.status).toBe("authenticated");
    expect(auth.accountDeleted).toBe(false); // it was not theirs
  });

  const lost = { "the connection dropped": () => { throw new TypeError("Failed to fetch"); }, "the host gave up waiting": () => new Response("", { status: 504 }), "its answer broke off": () => new Response('{"messa') };

  it.each(Object.entries(lost))("finds out for itself that the account is gone when %s", async (_, answer) => {
    routes[DELETE] = answer as () => Response;
    keep("u");
    await signedIn();
    routes["/api/v1/auth/me"] = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    await act(() => auth.deleteAccount({ password: typed }));
    expect(auth.accountDeleted).toBe(true);
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(readConversations("u")).toEqual([]);
  });

  it.each(Object.entries(lost))("does not claim it when the account is still there after %s", async (_, answer) => {
    routes[DELETE] = answer as () => Response;
    keep("u");
    await signedIn();
    await act(() => expect(auth.deleteAccount({ password: typed })).rejects.toMatchObject({ unanswered: true }));
    expect(auth.accountDeleted).toBe(false);
    expect(auth.status).toBe("authenticated");
    expect(readConversations("u")).toHaveLength(1);
  });

  it("takes the app at its word when it says no, without asking again", async () => {
    routes[DELETE] = () => reply(503, { code: "service_unavailable", message: "Try again in a few minutes." });
    await signedIn();
    calls = [];
    await act(() => expect(auth.deleteAccount({ password: typed })).rejects.toMatchObject({ unanswered: false }));
    expect(calls.map((c) => c.path)).toEqual([DELETE]);
  });

  it("says so however soon after signing in it was", async () => {
    routes[DELETE] = deleted;
    /** Deletes the account as soon as it is on screen, before React has run the effects of putting it there. */
    function Hasty() {
      const { user, deleteAccount } = useAuth();
      React.useLayoutEffect(() => { if (user) void deleteAccount({ password: typed }); }, [user, deleteAccount]);
      return <Probe />;
    }
    render(<AuthProvider><Hasty /></AuthProvider>);
    // Not in `act`, which would run them first. It ends when the page says so, however long that takes.
    await screen.findByText("anonymous", {}, { timeout: 60_000 });
    expect(auth.accountDeleted).toBe(true);
  });

  it("stops saying so once someone signs in", async () => {
    routes[DELETE] = deleted;
    routes["/api/v1/auth/login"] = () => reply(200, { access_token: "new-token", token_type: "bearer", expires_in: 60, user: { ...USER, id: "v" }, request_id: "r" });
    await signedIn();
    await act(() => auth.deleteAccount({ email: "u@example.com" }));
    expect(auth.accountDeleted).toBe(true);
    await act(() => auth.login("v@example.com", "some-pass-1"));
    expect(auth.accountDeleted).toBe(false);
  });
});

describe("changing the password", () => {
  it("keeps this device signed in with the new token", async () => {
    routes["/api/v1/auth/password"] = () => reply(200, { access_token: "new-token", token_type: "bearer", expires_in: 60, user: { ...USER, name: "Sam R" }, request_id: "r" });
    await signedIn();
    await act(() => auth.changePassword("old-pass-1", "new-pass-22"));
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/password", auth: "Bearer old-token", body: { current_password: "old-pass-1", new_password: "new-pass-22" } });
    expect(getToken()).toBe("new-token");
    expect(auth.user?.name).toBe("Sam R");
  });

  it("does not sign anyone out for a wrong current password", async () => {
    routes["/api/v1/auth/password"] = () => reply(401, { code: "invalid_credentials", message: "That is not your current password." });
    await signedIn();
    await act(() => expect(auth.changePassword("wrong-pass", "new-pass-22")).rejects.toThrow("That is not your current password."));
    expect(getToken()).toBe("old-token");
    expect(screen.getByText("authenticated")).toBeInTheDocument();
  });

  it("goes back to sign in when the session itself is over", async () => {
    routes["/api/v1/auth/password"] = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    await signedIn();
    await act(() => expect(auth.changePassword("old-pass-1", "new-pass-22")).rejects.toThrow());
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
  });
});

describe("signing up", () => {
  const session = { access_token: "new-token", token_type: "bearer", expires_in: 60, user: { ...USER, name: "Ann" }, request_id: "r" };

  beforeEach(() => setToken(null));

  const signedOut = () => open("anonymous");

  it("signs in at once where the server asks for no code", async () => {
    routes["/api/v1/auth/signup"] = () => reply(201, session);
    await signedOut();
    let answer: unknown;
    await act(async () => { answer = await auth.signup("u@example.com", "w", "Ann"); });
    expect(answer).toBeNull();
    expect(screen.getByText("authenticated")).toBeInTheDocument();
    expect(getToken()).toBe("new-token");
  });

  it("stays signed out until the code is confirmed", async () => {
    const sent = { signup_id: "s1", email: "u@example.com", expires_in: 3600, request_id: "r" };
    routes["/api/v1/auth/signup"] = () => reply(202, sent);
    routes["/api/v1/auth/signup/confirm"] = () => reply(201, session);
    await signedOut();
    let answer: unknown;
    await act(async () => { answer = await auth.signup("u@example.com", "w"); });
    expect(answer).toEqual(sent);
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();

    await act(() => auth.confirmSignup("s1", "12345678"));
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/signup/confirm", method: "POST", body: { signup_id: "s1", code: "12345678" } });
    expect(getToken()).toBe("new-token");
    expect(auth.user?.name).toBe("Ann");
    expect(screen.getByText("authenticated")).toBeInTheDocument();
  });
});
