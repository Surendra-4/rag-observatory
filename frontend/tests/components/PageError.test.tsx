import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => now.path }));

import PageError from "@/app/error";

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
