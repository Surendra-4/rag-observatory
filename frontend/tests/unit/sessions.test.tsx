import { act, render, screen } from "@testing-library/react";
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
  if (token === null) window.localStorage.removeItem("vfr_access_token");
  else window.localStorage.setItem("vfr_access_token", token);
  window.dispatchEvent(new StorageEvent("storage", { key: "vfr_access_token", newValue: token }));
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

async function signedIn() {
  render(<AuthProvider><Probe /></AuthProvider>);
  await screen.findByText("authenticated");
}

describe("signing out", () => {
  it("tells the server which session to end before forgetting it", async () => {
    routes["/api/v1/auth/logout"] = () => reply(200, { message: "Signed out." });
    await signedIn();
    act(() => auth.logout());
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/logout", method: "POST", auth: "Bearer old-token" });
    expect(getToken()).toBeNull();
    expect(screen.getByText("anonymous")).toBeInTheDocument();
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
    await act(() => auth.refresh());
    expect(screen.getByText("anonymous")).toBeInTheDocument();
    expect(readConversations("u")).toEqual([]);
  });

  it("keeps the conversations of a session that simply ran out, for when its owner signs in again", async () => {
    setToken(tokenFor("u", -60));
    keep("u");
    routes["/api/v1/auth/me"] = () => reply(401, { code: "unauthorized", message: "Authentication required" });
    render(<AuthProvider><Probe /></AuthProvider>);
    await screen.findByText("anonymous");
    expect(getToken()).toBeNull();
    expect(readConversations("u")).toHaveLength(1);
  });

  it("does not sign anyone out because the server stumbled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      routes["/api/v1/auth/me"] = () => reply(503, { code: "service_unavailable", message: "Try again." });
      render(<AuthProvider><Probe /></AuthProvider>);
      await screen.findByText("loading");
      await vi.waitFor(() => expect(calls.filter((c) => c.path === "/api/v1/auth/me").length).toBe(1));
      expect(getToken()).toBe("old-token"); // still signed in, as far as anyone knows
      routes["/api/v1/auth/me"] = () => reply(200, { user: USER, request_id: "r" });
      await act(() => vi.advanceTimersByTimeAsync(3100));
      await screen.findByText("authenticated");
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows another tab: signed out there is signed out here, and another account there is loaded here", async () => {
    await signedIn();
    routes["/api/v1/auth/me"] = () => reply(200, { user: { ...USER, id: "v", name: "Robin" }, request_id: "r" });
    await act(async () => {
      window.localStorage.setItem("vfr_access_token", "robins-token");
      window.dispatchEvent(new StorageEvent("storage", { key: "vfr_access_token", newValue: "robins-token" }));
    });
    expect(calls.at(-1)).toMatchObject({ path: "/api/v1/auth/me", auth: "Bearer robins-token" });
    await vi.waitFor(() => expect(auth.user?.name).toBe("Robin"));

    act(() => {
      window.localStorage.removeItem("vfr_access_token");
      window.dispatchEvent(new StorageEvent("storage", { key: "vfr_access_token", newValue: null }));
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
