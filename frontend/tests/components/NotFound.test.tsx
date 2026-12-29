import { readdirSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** `ready` is false until it is known whether anyone is signed in. */
const now = vi.hoisted(() => ({ path: "/no-such-page", replace: vi.fn(), auth: {} as object }));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: now.replace, push: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => now.auth }));
// The page that broke tells the server so, and would load itself afresh: neither goes anywhere from a test.
vi.mock("@/lib/pageErrors", () => ({ tellOfPageError: vi.fn() }));
vi.mock("@/lib/loadAfresh", () => ({ loadAfresh: vi.fn() }));

import PageError from "@/app/error";
import NotFound from "@/app/not-found";
import { AppFrame } from "@/components/layout/AppFrame";
import { kindOf } from "@/components/layout/rooms";

const NOBODY = { status: "anonymous", ready: true, user: null };

beforeEach(() => {
  now.path = "/no-such-page";
  now.auth = NOBODY;
  now.replace.mockReset();
  // The frame asks its server a thing or two. No server is there in a test, and none on this machine is to be asked instead.
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("no server in a test")));
});
afterEach(() => vi.unstubAllGlobals());

const places = () => within(screen.getByRole("navigation", { name: "Places to go", hidden: true })).getAllByRole("link", { hidden: true }).map((link) => [link.textContent, link.getAttribute("href")]);

describe("an address with no page", () => {
  it.each(["/no-such-page", "/files/one/two", "/ask/me", "/settingsx"])("such as %s says so to a visitor, under their header, and asks for no account", (address) => {
    now.path = address;
    render(<AppFrame><NotFound /></AppFrame>);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("There is no page here");
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("heading", { level: 1 }));
    expect(now.replace).not.toHaveBeenCalled();
  });

  it("offers a visitor the pages that are open to everyone, and a member their rooms", () => {
    const { rerender } = render(<NotFound />);
    expect(places()).toEqual([["Home", "/"], ["How it works", "/learn"], ["Findings", "/findings"]]);
    now.auth = { status: "authenticated", ready: true, user: { id: "u" } };
    rerender(<NotFound />);
    expect(places()).toEqual([["Ask", "/ask"], ["Files", "/files"], ["Indexes", "/indexes"], ["How it works", "/learn"], ["Findings", "/findings"]]);
  });

  it("shows no places before it is known whose they are, and those for everyone when the server does not say", () => {
    now.auth = { status: "loading", ready: false, user: null };
    const { rerender } = render(<NotFound />);
    expect(screen.getByRole("navigation", { name: "Places to go", hidden: true })).toHaveClass("invisible");
    now.auth = { status: "loading", ready: true, user: null };
    rerender(<NotFound />);
    expect(screen.getByRole("navigation", { name: "Places to go" })).not.toHaveClass("invisible");
    expect(places()[0]).toEqual(["Home", "/"]);
  });
});

describe("a page that broke", () => {
  const reset = vi.fn();
  const broken = () => <AppFrame><PageError error={new Error("boom")} reset={reset} /></AppFrame>;
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => vi.restoreAllMocks());

  it("says so in the same frame as an address with no page, and can be tried again", () => {
    now.path = "/learn";
    render(<><AppFrame><NotFound /></AppFrame>{broken()}</>);
    const [missing, error] = screen.getAllByRole("heading", { level: 1 });
    expect(error).toHaveTextContent("This page stopped working");
    expect(error.className).toBe(missing.className);
    expect(error.parentElement!.parentElement!.className).toBe(missing.parentElement!.parentElement!.className);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith("[page error]", expect.objectContaining({ message: "boom" }));
  });

  it.each(["/", "/login", "/auth/callback"])("is under the same header at %s, in the one place for the page", (address) => {
    now.path = address;
    render(broken());
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(within(screen.getByRole("main")).getByRole("heading", { level: 1 })).toHaveTextContent("This page stopped working");
  });
});

// Whatever is not named as someone's own is open to everyone, so a page that is forgotten there would be too.
it("asks for an account on every page of the app but those that are for everyone", () => {
  const app = path.resolve(__dirname, "../../src/app");
  const pages = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((file) => path.basename(file) === "page.tsx")
    .map((file) => `/${path.dirname(file).replace(/^\.$/, "").replace(/\[\w+\]/g, "one")}`);
  expect(pages.length).toBeGreaterThan(12);
  // But for the page that opens the link to a pipeline, which is for everyone too, once it is written.
  expect(pages.filter((page) => kindOf(page) !== "account" && page !== "/p").sort()).toEqual([
    "/", "/about", "/auth/callback", "/findings", "/findings/one", "/learn", "/learn/glossary", "/learn/one", "/login",
    "/newsletter/confirm", "/newsletter/stop", "/privacy", "/reset", "/signup", "/support", "/terms",
  ]);
});
