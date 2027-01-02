import * as React from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LoginPage from "@/app/login/page";
import { AuthCard } from "@/components/auth/AuthCard";
import { SheetOpening } from "@/components/auth/SheetOpening";
import { SHEETS } from "@/components/auth/sheets";
import { LoadingMap } from "@/components/lab/map/Blank";
import { Waiting } from "@/components/ui/Section";
import { authApi } from "@/lib/api";
import { signInAsBuilt } from "@/lib/serverAsBuilt";
import { expectAccessible } from "../setup/accessible";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ login: vi.fn(), signup: vi.fn(), confirmSignup: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => {} }), useSearchParams: () => new URLSearchParams() }));

const TOGETHER = { NEXT_PUBLIC_API_BASE_URL: "/" };
const BOTH = { google: true, github: true, confirms: true, counts: true };

beforeEach(() => { vi.spyOn(authApi, "getProviders").mockReturnValue(new Promise(() => {})); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("a sign-in page before its scripts are there", () => {
  it("says what it is, and that its form is on its way", () => {
    render(<SheetOpening {...SHEETS.login} fields={2} asBuilt={BOTH} />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Opening the form");
    expect(screen.queryByRole("textbox")).toBeNull(); // nothing to type into that nobody reads
  });

  it("has the title and the line of the form that takes its place", () => {
    // For someone who has signed in here. To one who never has, the form says other words in the same places (FirstSteps.test.tsx).
    window.localStorage.setItem("rag_signed_in_here", "yes");
    for (const mode of ["login", "signup"] as const) {
      const { unmount } = render(<AuthCard mode={mode} />);
      expect(screen.getByRole("heading", { level: 1, name: SHEETS[mode].title })).toBeInTheDocument();
      expect(screen.getByText(SHEETS[mode].line)).toBeInTheDocument();
      unmount();
    }
  });
});

describe("the ways to sign in", () => {
  it("are there from the start where the build knew of them, so that the form does not move when the server answers", () => {
    render(<AuthCard mode="login" asBuilt={BOTH} />);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
  });

  it("are the server's own once it has answered", async () => {
    vi.mocked(authApi.getProviders).mockResolvedValue({ password: true, google: false, github: true, auth_required: true, request_id: "r" });
    await act(async () => { render(<AuthCard mode="login" asBuilt={BOTH} />); });
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
  });

  it("are read from the settings of a server that is built together with the site, and from no secret", () => {
    const read: string[] = [];
    const watched = (env: Record<string, string>) => new Proxy(env, { get: (all, name: string) => { read.push(name); return all[name]; } });
    expect(signInAsBuilt(watched({ ...TOGETHER, RAG_AUTH__GOOGLE_CLIENT_ID: "one", VFR_AUTH__GITHUB_CLIENT_ID: "two", RAG_AUTH__SMTP_HOST: "mail" }))).toEqual(BOTH);
    expect(read.filter((name) => /SECRET|PASS/.test(name))).toEqual([]);
    expect(signInAsBuilt({ ...TOGETHER, RAG_AUTH__GOOGLE_CLIENT_ID: " ", RAG_USAGE__COUNTED: "false" })).toEqual({ google: false, github: false, confirms: false, counts: false });
    expect(signInAsBuilt({ RAG_AUTH__GOOGLE_CLIENT_ID: "one" })).toBeNull(); // built by itself: it knows no server
  });

  it("reach the page as it is built", () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/");
    vi.stubEnv("RAG_AUTH__GOOGLE_CLIENT_ID", "one");
    render(<LoginPage />);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
  });
});

describe("a wait", () => {
  it("says what it is for, and after a while that it is long", () => {
    vi.useFakeTimers();
    render(<Waiting label="Loading your files" />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/^Loading your files$/);
    act(() => { vi.advanceTimersByTime(14_000); });
    expect(status).toHaveTextContent(/^Loading your files$/);
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(status).toHaveTextContent("Loading your files. This takes longer than usual. If nothing comes, load the page again.");
  });

  it("says so in the place of a map too, and begins anew with every step that is made", () => {
    vi.useFakeTimers();
    const { rerender } = render(<LoadingMap words="Reading your passages: 100 of 300" />);
    act(() => { vi.advanceTimersByTime(14_000); });
    rerender(<LoadingMap words="Reading your passages: 200 of 300" />);
    act(() => { vi.advanceTimersByTime(14_000); });
    expect(screen.getByRole("status")).toHaveTextContent(/^Reading your passages: 200 of 300$/);
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(screen.getByRole("status")).toHaveTextContent("This takes longer than usual. If nothing comes, load the page again.");
  });
});

it.each(["login", "signup"] as const)("the form to %s breaks none of the rules of accessibility that a program can tell", async (mode) => {
  render(<main><AuthCard mode={mode} asBuilt={BOTH} /></main>);
  await expectAccessible();
});
