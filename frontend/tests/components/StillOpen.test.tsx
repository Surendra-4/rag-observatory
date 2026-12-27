import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({ path: "/login", auth: {} as object }));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => now.auth }));

import { AppFrame } from "@/components/layout/AppFrame";

const SAID = "You are signed out here, but your session is still open on the server";
const why = new Error("The server could not be reached. Check your connection and try again.");
const end = vi.fn();
const nobody = { status: "anonymous", ready: true, user: null, stillOpen: { why, end } };

beforeEach(() => { end.mockReset(); });

it.each(["/", "/login", "/learn", "/no-such-page"])("a sign-out that the server has not heard of is said at %s, with the reason and a way to try again", (path) => {
  now.path = path;
  now.auth = nobody;
  render(<AppFrame>the page</AppFrame>);
  expect(screen.getByText("the page")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(`${SAID}${why.message}`);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(end).toHaveBeenCalledTimes(1);
});

it("nothing is said once it has, nor to someone who has signed in since", () => {
  now.path = "/";
  now.auth = { ...nobody, stillOpen: null };
  const { rerender } = render(<AppFrame>the page</AppFrame>);
  expect(screen.queryByRole("alert")).toBeNull();
  now.auth = { ...nobody, status: "authenticated" };
  rerender(<AppFrame>the page</AppFrame>);
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([["/files", "Opening your account"], ["/learn", "the page"]])("%s says why it takes so long until the server has said who is signed in", (path, there) => {
  now.path = path;
  now.auth = { status: "loading", ready: false, user: null, noAnswer: null };
  const { rerender } = render(<AppFrame>the page</AppFrame>);
  expect(screen.getByText(there)).toBeInTheDocument();
  expect(screen.queryByText(/could not be reached/)).toBeNull();
  now.auth = { status: "loading", ready: true, user: null, noAnswer: why };
  rerender(<AppFrame>the page</AppFrame>);
  expect(screen.getByText(there)).toBeInTheDocument();
  expect(screen.getByText(/could not be reached/)).toHaveTextContent("The server could not be reached. Check your connection and try again. This page keeps trying by itself.");
});
