import * as React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ replace: vi.fn(), query: "", started: [] as string[][] }));
vi.mock("next/navigation", () => {
  const router = { replace: mocks.replace };
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams(mocks.query) };
});

import AuthCallbackPage from "@/app/auth/callback/page";
import { AuthCard } from "@/components/auth/AuthCard";
import { SocialButtons } from "@/components/auth/SocialButtons";
import { authApi } from "@/lib/api";
import { AuthProvider } from "@/lib/auth/AuthContext";
import { getToken, setToken } from "@/lib/auth/token";

/** A token as the server makes them, as far as this browser can read one. */
const tokenOf = (account: string) => `h.${btoa(JSON.stringify({ sub: account, exp: Date.now() / 1000 + 3600 }))}.s`;
const [MINE, THEIRS] = [tokenOf("me"), tokenOf("them")];
const accountOf = (token: string | null) => JSON.parse(atob(token!.split(".")[1])).sub as string;

beforeEach(() => {
  window.sessionStorage.clear();
  mocks.replace.mockReset();
  mocks.query = "";
  mocks.started = [];
  setToken(null);
  vi.spyOn(authApi, "getProviders").mockResolvedValue({ password: true, google: true, github: true, auth_required: true } as never);
  vi.spyOn(authApi, "me").mockImplementation(async () => ({ user: { id: accountOf(getToken()), email: `${accountOf(getToken())}@example.com` }, request_id: "r" }) as never);
  vi.spyOn(authApi, "oauthStartUrl").mockImplementation((...asked) => { mocks.started.push(asked); return "#gone"; });
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** Press the button for Google, and say what the tab gave the server to hand back. */
function begin(next?: string): string {
  const { unmount } = render(<SocialButtons google github={false} next={next} />);
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  unmount();
  const [provider, tab] = mocks.started.at(-1)!;
  expect(provider).toBe("google");
  return tab;
}

/** Come to the page by an address that ends in `answer`. */
async function arrive(answer: string, Around: React.ElementType = React.Fragment) {
  window.history.replaceState(null, "", `/auth/callback${answer}`);
  let page!: ReturnType<typeof render>;
  await act(async () => { page = render(<Around><AuthProvider><AuthCallbackPage /></AuthProvider></Around>); });
  expect(window.location.href).toBe(`${window.location.origin}/auth/callback`); // whatever came of it, no token stays in the address
  return page;
}

function refused(link: [name: string, to: string]) {
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This sign-in was not used");
  expect(screen.getByRole("alert")).toHaveTextContent(/^It did not start in this tab, so it could belong to someone else\./);
  expect(screen.getByRole("link", { name: link[0] })).toHaveAttribute("href", link[1]);
  expect(mocks.replace).not.toHaveBeenCalled();
}
const SIGN_IN: [string, string] = ["Sign in", "/login"];

describe("the answer to a sign-in with Google or GitHub", () => {
  it("signs in the tab that asked for it", async () => {
    const tab = begin();
    await arrive(`#access_token=${MINE}&tab=${tab}`);
    expect(getToken()).toBe(MINE);
    expect(mocks.replace.mock.calls).toEqual([["/"]]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does so once where effects run twice", async () => {
    const tab = begin();
    await arrive(`#access_token=${MINE}&tab=${tab}`, React.StrictMode);
    expect(getToken()).toBe(MINE);
    expect(mocks.replace.mock.calls).toEqual([["/"]]);
  });

  it("is refused in a tab that did not ask", async () => {
    await arrive(`#access_token=${THEIRS}&tab=${"a".repeat(48)}`);
    refused(SIGN_IN);
    expect(getToken()).toBeNull();
    expect(authApi.me).not.toHaveBeenCalled();
  });

  it.each([
    ["nothing", ""], ["an empty value", "&tab="], ["a value of its own", `&tab=${"a".repeat(48)}`], ["the word null", "&tab=null"],
  ])("is refused with %s in it while the tab waits for another", async (_, rest) => {
    begin();
    await arrive(`#access_token=${THEIRS}${rest}`);
    refused(SIGN_IN);
    expect(getToken()).toBeNull();
  });

  it("leaves whoever is signed in as they are when nobody asked for it", async () => {
    setToken(MINE);
    await arrive(`#access_token=${THEIRS}`);
    refused(["Continue", "/"]);
    expect(screen.getByText("me@example.com")).toBeInTheDocument();
    expect(getToken()).toBe(MINE);
    expect(window.localStorage.getItem("rag_access_token")).toBe(MINE);
  });

  it("is taken once: the same value does not let a second one in", async () => {
    const tab = begin();
    const { unmount } = await arrive(`#access_token=${MINE}&tab=${tab}`);
    unmount();
    mocks.replace.mockReset();
    await arrive(`#access_token=${THEIRS}&tab=${tab}`);
    refused(["Continue", "/"]);
    expect(getToken()).toBe(MINE);
  });

  it("is over once a wrong one came: the right one does not count after that", async () => {
    const tab = begin();
    (await arrive(`#access_token=${THEIRS}`)).unmount();
    await arrive(`#access_token=${MINE}&tab=${tab}`);
    refused(SIGN_IN);
    expect(getToken()).toBeNull();
  });

  it("only counts for the button pressed last, with a new value each time", async () => {
    const [first, last] = [begin(), begin()];
    expect(first).toMatch(/^[0-9a-f]{48}$/);
    expect(last).not.toBe(first);
    await arrive(`#access_token=${MINE}&tab=${first}`);
    refused(SIGN_IN);
  });

  it.each(["", "#", "#tab=x"])("says so without a token (%s)", async (answer) => {
    await arrive(answer);
    refused(SIGN_IN);
  });

  it("is refused where the browser keeps nothing", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    await arrive(`#access_token=${THEIRS}`);
    refused(SIGN_IN);
    expect(getToken()).toBeNull();
  });
});

describe("where a sign-in with Google or GitHub leads", () => {
  const landed = () => mocks.replace.mock.calls;

  it("is the room that the sign-in page was asked for", async () => {
    mocks.query = "next=%2Ffiles%2Fdoc_1%3Fpassage%3D3";
    const { unmount } = render(<AuthProvider><AuthCard mode="login" /></AuthProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    unmount();
    mocks.query = "";
    await arrive(`#access_token=${MINE}&tab=${mocks.started[0][1]}`);
    expect(getToken()).toBe(MINE);
    expect(landed()).toEqual([["/files/doc_1?passage=3"]]);
    // It says so to no one: the server is told the value to hand back, as before.
    expect(mocks.started).toEqual([["google", expect.stringMatching(/^[0-9a-f]{48}$/)]]);
    expect(Object.keys(window.sessionStorage).filter((key) => key.startsWith("rag_oauth"))).toEqual([]);
  });

  it("is their files for an account that was just made, where they were on their way nowhere", async () => {
    vi.spyOn(authApi, "me").mockResolvedValue({ user: { id: "me", email: "me@example.com", created_at: new Date().toISOString() }, request_id: "r" } as never);
    await arrive(`#access_token=${MINE}&tab=${begin()}`);
    await waitFor(() => expect(landed()).toEqual([["/files"]]));
  });

  it("is the home page without one, also where an earlier try in this tab had one", async () => {
    begin("/files");
    const tab = begin();
    await arrive(`#access_token=${MINE}&tab=${tab}`);
    expect(landed()).toEqual([["/"]]);
  });

  it.each(["https://other.example/", "//other.example", "/\t/other.example", "/.//other.example", "/login?next=/files", `/auth/callback#access_token=${THEIRS}`, "files"])("is the home page where the page asked for is none to go to (%j)", async (next) => {
    const tab = begin(next);
    expect(window.sessionStorage.getItem("rag_oauth_next")).toBeNull();
    // And not either if something else in the browser put it there.
    window.sessionStorage.setItem("rag_oauth_next", next);
    await arrive(`#access_token=${MINE}&tab=${tab}`);
    expect(landed()).toEqual([["/"]]);
  });

  it("lets no answer in that was not asked for, and is over with the one that came", async () => {
    const tab = begin("/files");
    const { unmount } = await arrive(`#access_token=${THEIRS}`);
    refused(["Sign in", "/login?next=%2Ffiles"]); // where they were going is not lost with it
    unmount();
    expect(window.sessionStorage.getItem("rag_oauth_next")).toBeNull();
    await arrive(`#access_token=${MINE}&tab=${tab}`);
    refused(SIGN_IN);
    expect(getToken()).toBeNull();
  });
});

describe("someone who comes back from Google or GitHub without a sign-in", () => {
  /** The sign-in page at the end of `query`, as the server leads there. */
  async function back(query: string, Around: React.ElementType = React.Fragment) {
    mocks.query = query;
    let page!: ReturnType<typeof render>;
    await act(async () => { page = render(<Around><AuthProvider><AuthCard mode="login" /></AuthProvider></Around>); });
    return page;
  }
  const ROOM = "/files/doc_1?passage=3";
  const WITH_ROOM = "next=%2Ffiles%2Fdoc_1%3Fpassage%3D3";

  it.each([["once", React.Fragment], ["where effects run twice", React.StrictMode]])("still has the room they were on their way to (%s)", async (_, Around) => {
    begin(ROOM);
    const { unmount } = await back("error=access_denied", Around);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(mocks.replace.mock.calls).toEqual([[`/login?${WITH_ROOM}&error=access_denied`]]);
    expect(window.sessionStorage.getItem("rag_oauth_next")).toBeNull();
    unmount();
    // There, whatever they do next leads to it: another try, a new account, a new password, or a password.
    mocks.replace.mockReset();
    await back(`${WITH_ROOM}&error=access_denied`, Around);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", `/signup?${WITH_ROOM}`);
    expect(screen.getByRole("link", { name: "Forgot your password?" })).toHaveAttribute("href", `/reset?${WITH_ROOM}`);
    fireEvent.click(await screen.findByRole("button", { name: "Continue with GitHub" }));
    expect(window.sessionStorage.getItem("rag_oauth_next")).toBe(ROOM);
  });

  it("has none without one, also where an earlier try in this tab had one", async () => {
    begin(ROOM);
    begin();
    await back("error=access_denied");
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup");
  });

  it.each(["https://other.example/", "//other.example", "/\t/other.example", "/.//other.example", "/login?next=/files", `/auth/callback#access_token=${THEIRS}`])("has none where that is no place to go to (%j)", async (next) => {
    // `beginOAuth` keeps no such thing: something else in the browser put it there.
    window.sessionStorage.setItem("rag_oauth_next", next);
    (await back("error=access_denied")).unmount();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("rag_oauth_next")).toBeNull();
    window.sessionStorage.setItem("rag_oauth_next", next);
    await arrive("#");
    refused(SIGN_IN);
  });

  it("goes by the address where that has a place already", async () => {
    begin(ROOM);
    await back("next=%2Findexes&error=access_denied");
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup?next=%2Findexes");
  });

  it("is what makes the page look: without an error the tab keeps it for the answer that is still to come", async () => {
    const tab = begin(ROOM);
    (await back("")).unmount();
    expect(mocks.replace).not.toHaveBeenCalled();
    await arrive(`#access_token=${MINE}&tab=${tab}`);
    expect(mocks.replace.mock.calls).toEqual([[ROOM]]);
  });
});

it("a sign-in page whose `next` is such an answer leads to the home page, as whoever signed in", async () => {
  mocks.query = `next=${encodeURIComponent(`/auth/callback#access_token=${THEIRS}`)}`;
  vi.spyOn(authApi, "login").mockResolvedValue({ access_token: MINE, user: { id: "me", email: "me@example.com" } } as never);
  await act(async () => { render(<AuthProvider><AuthCard mode="login" /></AuthProvider>); });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "me@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: ["made", "up", "word"].join("-") } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(mocks.replace.mock.calls).toEqual([["/"]]));
  expect(getToken()).toBe(MINE);
});

it("the server is told the value to hand back", () => {
  vi.mocked(authApi.oauthStartUrl).mockRestore();
  expect(authApi.oauthStartUrl("github", "abc_-9")).toMatch(/\/api\/v1\/auth\/github\?tab=abc_-9$/);
});
