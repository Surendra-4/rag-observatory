import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Where someone is once they have signed in, by each of the ways there are: on the home page, under a member's header. Whoever was
// on the way to another page goes on to that one. The whole of it is drawn, frame and sign-in state included, and only the server is made up.

/** The address in the tab, and those it went to by itself. */
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const at = () => window.location.pathname + window.location.search;
  return {
    went: [] as string[],
    at,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    go(address: string) { nav.went.push(address); window.history.replaceState(null, "", address); listeners.forEach((listener) => listener()); },
  };
});
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await vi.importActual<typeof React>("react");
  const router = { push: nav.go, replace: nav.go };
  const useAddress = () => new URL(useSyncExternalStore(nav.subscribe, nav.at), "https://this.site");
  return {
    useRouter: () => router, usePathname: () => useAddress().pathname,
    useSearchParams: () => { const { search } = useAddress(); return useMemo(() => new URLSearchParams(search), [search]); },
  };
});
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

import AuthCallbackPage from "@/app/auth/callback/page";
import LoginPage from "@/app/login/page";
import ResetPage from "@/app/reset/page";
import SignupPage from "@/app/signup/page";
import { AppFrame } from "@/components/layout/AppFrame";
import { authApi, documentsApi, statusApi } from "@/lib/api";
import { AuthProvider } from "@/lib/auth/AuthContext";
import { beginOAuth } from "@/lib/auth/oauthTab";
import { getToken, setToken } from "@/lib/auth/token";
import { noteSignIn } from "@/lib/auth/beenHere";
import { AccountServer } from "../setup/accountServer";

const MINE = `h.${btoa(JSON.stringify({ sub: "me", exp: Date.now() / 1000 + 3600 }))}.s`;
const ME = { id: "me", email: "me@example.com", name: "Me", is_admin: false };
const IN = { access_token: MINE, user: ME, request_id: "r" } as never;
/** No password of anybody: made up here, at each run. */
const word = () => crypto.randomUUID();

const PAGES: Record<string, React.ReactNode> = {
  "/": <h1>The home page</h1>, "/login": <LoginPage />, "/signup": <SignupPage />, "/reset": <ResetPage />, "/auth/callback": <AuthCallbackPage />,
};
function Site() {
  const path = usePathname();
  return <AuthProvider><AppFrame><React.Fragment key={path}>{PAGES[path] ?? <h1>The page at {path}</h1>}</React.Fragment></AppFrame></AuthProvider>;
}

/** All that was on the page for a moment. */
let said: string;
let watch: MutationObserver;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  setToken(null);
  new AccountServer();
  nav.went.length = 0;
  said = "";
  watch = new MutationObserver(() => { said += document.body.textContent; });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  vi.spyOn(authApi, "getProviders").mockResolvedValue({ password: true, google: true, github: true, auth_required: true } as never);
  vi.spyOn(authApi, "me").mockResolvedValue({ user: ME, request_id: "r" } as never);
  vi.spyOn(authApi, "login").mockResolvedValue(IN);
});
afterEach(() => {
  watch.disconnect();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const open = (address: string) => { window.history.replaceState(null, "", address); return act(async () => { render(<Site />); }); };
const type = (field: string, text: string) => fireEvent.change(screen.getByLabelText(field), { target: { value: text } });
const main = () => within(screen.getByRole("main"));
const press = (name: string) => act(async () => { fireEvent.click(main().getByRole("button", { name })); });

/** Where each way in leads someone who was on their way nowhere: an account just made goes to its files, to add the first. */
const WAYS: [string, (query: string, next: string | null) => Promise<void>, "/" | "/files"][] = [
  ["with a password", async (query) => {
    await open(`/login${query}`);
    type("Email", ME.email);
    type("Password", word());
    await press("Sign in");
  }, "/"],
  ["by signing up, once the code from the mail is typed", async (query) => {
    vi.spyOn(authApi, "signup").mockResolvedValue({ signup_id: "s", email: ME.email, expires_in: 600 } as never);
    vi.spyOn(authApi, "confirmSignup").mockResolvedValue(IN);
    await open(`/signup${query}`);
    type("Email", ME.email);
    type("Password", word());
    await press("Create account");
    expect(nav.went).toEqual([]);
    type("Code", "12345678");
    await press("Confirm");
  }, "/files"],
  ["by signing up where no code is asked for", async (query) => {
    vi.spyOn(authApi, "signup").mockResolvedValue(IN);
    await open(`/signup${query}`);
    type("Email", ME.email);
    type("Password", word());
    await press("Create account");
  }, "/files"],
  ["through Google or GitHub", async (_, next) => {
    const tab = beginOAuth(next);
    await open(`/auth/callback#access_token=${MINE}&tab=${tab}`);
  }, "/"], // the server does not say here that the account is new
];

describe.each(WAYS)("someone who came in %s", (_, comeIn, lands) => {
  it(`is taken to ${lands}, under the header of a member`, async () => {
    await comeIn("", null);
    await waitFor(() => expect(nav.went).toEqual([lands]));
    expect(getToken()).toBe(MINE);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(lands === "/" ? "The home page" : `The page at ${lands}`);
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("button", { name: "Account: Me" })).toBeInTheDocument();
    expect(header.getByRole("button", { name: "Ask your files" })).toBeInTheDocument();
    expect(header.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it.each(["/files", "/ask", "/files/doc_1?passage=3"])("goes on to %s where they were on the way to it", async (next) => {
    await comeIn(`?next=${encodeURIComponent(next)}`, next);
    await waitFor(() => expect(nav.went).toEqual([next]));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(`The page at ${next.split("?")[0]}`);
  });

  it(`is taken to ${lands} where the place they were to go to is on another site`, async () => {
    await comeIn("?next=%2F%2Fother.example", "//other.example");
    await waitFor(() => expect(nav.went).toEqual([lands]));
  });
});

it("the page that Google and GitHub lead back to stays the same one while the account opens, and never says that its answer was not used", async () => {
  const tab = beginOAuth("/files");
  await open(`/auth/callback#access_token=${MINE}&tab=${tab}`);
  await waitFor(() => expect(nav.went).toEqual(["/files"]));
  expect(said).toContain("Signing you in");
  expect(said).not.toContain("This sign-in was not used");
});

it("a new password signs nobody in, and leads to the sign-in page, which leads to the home page", async () => {
  vi.spyOn(authApi, "resetConfirm").mockResolvedValue({ user: ME, request_id: "r" } as never);
  await open("/reset?token=any");
  type("New password", word());
  await press("Save password");
  expect(getToken()).toBeNull();
  expect(nav.went).toEqual([]);
  expect(main().getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
});

it("someone who has signed in here and opens a room signed out comes to the sign-in page, and from there to that room", async () => {
  noteSignIn();
  await open("/files");
  await waitFor(() => expect(nav.went).toEqual(["/login?next=%2Ffiles"]));
  type("Email", ME.email);
  type("Password", word());
  await press("Sign in");
  await waitFor(() => expect(nav.went).toEqual(["/login?next=%2Ffiles", "/files"]));
});
