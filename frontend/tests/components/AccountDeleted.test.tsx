import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ path: "/account", replace: vi.fn(), accountDeleted: false }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
}));
// Whoever was here is signed out: by deleting their account, or in any other way.
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "anonymous", ready: true, user: null, accountDeleted: mocks.accountDeleted }),
}));

import HomePage from "@/app/page";
import { AppFrame } from "@/components/layout/AppFrame";

const SAID = "Your account, your conversations and your files were deleted.";

beforeEach(() => {
  mocks.path = "/account";
  mocks.replace.mockReset();
  mocks.accountDeleted = false;
});

describe("after deleting an account", () => {
  it("goes to the home page, not to a sign-in form", () => {
    mocks.accountDeleted = true;
    render(<AppFrame>account page</AppFrame>);
    expect(screen.queryByText("account page")).toBeNull();
    expect(mocks.replace.mock.calls).toEqual([["/"]]);
  });

  it("says so there, with focus on it", () => {
    mocks.path = "/";
    mocks.accountDeleted = true;
    render(<HomePage />);
    expect(screen.getByRole("status")).toHaveTextContent(SAID);
    expect(screen.getByRole("status")).toHaveFocus();
  });
});

describe("signed out in any other way", () => {
  it("goes to sign in, and back afterwards", () => {
    render(<AppFrame>account page</AppFrame>);
    expect(mocks.replace.mock.calls).toEqual([["/login?next=%2Faccount"]]);
  });

  it("the home page says nothing about an account", () => {
    mocks.path = "/";
    render(<HomePage />);
    expect(screen.queryByText(SAID)).toBeNull();
  });
});
