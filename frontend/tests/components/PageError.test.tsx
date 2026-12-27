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
it("leads home past what sends a member on to Ask, which may be what broke", () => {
  show("/ask");
  expect(screen.getByRole("link", { name: "Home page" })).toHaveAttribute("href", "/#top");
});

it.each([["/", 1], ["/login", 1], ["/auth/callback", 1], ["/dashboard", 0], ["/ask", 0], ["/learn", 0]])("bears the crest at %s only where the header went with the page (%i)", (path, crests) => {
  const { container } = show(path);
  expect(container.querySelectorAll("svg")).toHaveLength(crests);
});

it("hands the error on, to be told to the server without its text", () => {
  show("/ask");
  expect(tellOfPageError).toHaveBeenLastCalledWith(expect.objectContaining({ message: "boom" }));
});

it("says at once that the page changed, and puts the keys on the way out", () => {
  show("/ask");
  expect(screen.getByRole("alert")).toHaveTextContent("This page stopped working. Your files are safe.");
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
