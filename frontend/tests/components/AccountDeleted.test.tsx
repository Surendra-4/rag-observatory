import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ path: "/account", replace: vi.fn(), accountDeleted: false, notCleaned: 0 }));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
}));
// Whoever was here is signed out: by deleting their account, or in any other way.
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "anonymous", ready: true, user: null, accountDeleted: mocks.accountDeleted, notCleaned: mocks.notCleaned }),
}));

import HomePage from "@/app/page";
import { AppFrame } from "@/components/layout/AppFrame";
import { noteSignIn } from "@/lib/auth/beenHere";

const SAID = "Your account, your conversations and your files were deleted.";

beforeEach(() => {
  mocks.path = "/account";
  mocks.replace.mockReset();
  mocks.accountDeleted = false;
  mocks.notCleaned = 0;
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
    expect(screen.getByText(SAID).closest('[role="status"]')).toHaveFocus();
  });

  it("does not claim that all of it is gone when stored indexes may still hold some", () => {
    mocks.path = "/";
    mocks.accountDeleted = true;
    mocks.notCleaned = 1;
    render(<HomePage />);
    const notice = screen.getByText("Your account and files were deleted.").closest('[role="status"]');
    expect(notice).toHaveFocus();
    expect(notice).toHaveTextContent("1 place on the server could not be cleaned and may still hold their text. The server’s log says which.");
    expect(screen.queryByText(SAID)).toBeNull();
  });
});

describe("signed out in any other way", () => {
  it("goes to sign in, and back afterwards", () => {
    noteSignIn(); // they had signed in here
    render(<AppFrame>account page</AppFrame>);
    expect(mocks.replace.mock.calls).toEqual([["/login?next=%2Faccount"]]);
  });

  it("the home page says nothing about an account", () => {
    mocks.path = "/";
    render(<HomePage />);
    expect(screen.queryByText(SAID)).toBeNull();
  });
});
