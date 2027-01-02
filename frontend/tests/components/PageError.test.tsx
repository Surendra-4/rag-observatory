import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => now.path }));

vi.mock("@/lib/pageErrors", () => ({ tellOfPageError: vi.fn() }));
vi.mock("@/lib/loadAfresh", () => ({ loadAfresh: vi.fn() }));

import PageError from "@/app/error";
import { tellOfPageError } from "@/lib/pageErrors";

const show = (path: string) => {
  now.path = path;
  return render(<PageError error={new Error("boom")} reset={() => {}} />);
};

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

// What it says, and that it can be tried again, is in NotFound.test.tsx.
it("leads home", () => {
  show("/ask");
  expect(screen.getByRole("link", { name: "Home page" })).toHaveAttribute("href", "/");
});

it.each(["/", "/login", "/auth/callback", "/dashboard", "/ask", "/learn"])("has no crest of its own at %s, as the header stands on every page", (path) => {
  expect(show(path).container.querySelectorAll("svg")).toHaveLength(0);
});

it.each([["/", 1], ["/login", 0], ["/ask", 0], ["/learn", 0]])("is the main part of the page itself only at %s, where the page brings its own (%i)", (path, mains) => {
  expect(show(path).container.querySelectorAll("main#main")).toHaveLength(mains);
});

it.each([["/", 1], ["/login", 1], ["/ask", 1], ["/dashboard", 0], ["/learn", 0]])("keeps its text in line with the header at %s, where the page had the whole width (%i)", (path, wrapped) => {
  expect(show(path).container.querySelectorAll(`.${CSS.escape("max-w-[80.5rem]")}`)).toHaveLength(wrapped);
});

it("hands the error on, to be told to the server without its text", () => {
  show("/ask");
  expect(tellOfPageError).toHaveBeenLastCalledWith(expect.objectContaining({ message: "boom" }));
});

it("says at once that the page changed, and puts the keys on the way out", () => {
  show("/ask");
  expect(screen.getByRole("alert")).toHaveTextContent("Something broke on this page. Your files are safe.");
  expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
});

it("draws the page again at the first press and loads it afresh at the second, since what broke may still be in memory", async () => {
  vi.resetModules(); // whether it was tried before is forgotten
  const { default: Fresh } = await import("@/app/error");
  const { loadAfresh } = await import("@/lib/loadAfresh");
  const reset = vi.fn();
  render(<Fresh error={new Error("boom")} reset={reset} />);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect([reset, loadAfresh].map((did) => vi.mocked(did).mock.calls.length)).toEqual([1, 0]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect([reset, loadAfresh].map((did) => vi.mocked(did).mock.calls.length)).toEqual([1, 1]);
});
