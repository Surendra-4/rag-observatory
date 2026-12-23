import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  path: "/privacy",
  replace: vi.fn(),
  getProviders: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));

// A visitor who is not signed in.
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "anonymous", ready: true, user: null, login: vi.fn(), signup: vi.fn(), logout: vi.fn() }),
}));

vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...real,
    authApi: { ...real.authApi, getProviders: mocks.getProviders, oauthStartUrl: (p: string) => `http://b/${p}` },
  };
});

import HomePage from "@/app/page";
import LoginPage from "@/app/login/page";
import Privacy from "@/app/privacy/page";
import SignupPage from "@/app/signup/page";
import { AppFrame } from "@/components/layout/AppFrame";

const PARTS = [
  "Your account", "Your files", "Your questions", "Your conversations", "The server’s log", "Limits", "In your browser",
  "Other services", "What you can do yourself", "If you delete your account", "Servers without sign-in", "Contact",
];
const ADDRESS = "privacy@example.org";

function providers(auth_required: boolean) {
  return { password: true, google: false, github: false, auth_required, request_id: "r" };
}

beforeEach(() => {
  mocks.path = "/privacy";
  mocks.replace.mockReset();
  mocks.getProviders.mockReset();
  mocks.getProviders.mockResolvedValue(providers(true));
});

afterEach(() => vi.unstubAllEnvs());

describe("the privacy page", () => {
  it("has a title, a fixed date and every part", () => {
    render(<Privacy />);
    expect(screen.getByRole("heading", { level: 1, name: "Privacy" })).toBeInTheDocument();
    expect(screen.getByText("Last updated 23 December 2026.")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(PARTS);
  });

  it("lists the cookie and everything kept in the browser", () => {
    render(<Privacy />);
    for (const name of [
      "vfr_access_token", "vf_conversations_…", "vf_writing_…", "vf_open_conversation_…", "vf_pending_question", "vf_waiting_signup",
      "vfr_theme", "vfr_uploads_seen:…", "vfr_api_base_url", "vfr_oauth_state",
    ]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it("names none of the services a copy may use: whoever runs it chooses them", () => {
    render(<Privacy />);
    expect(document.body.textContent).not.toMatch(/vercel|neon|postgres|groq|openai|anthropic|gemini|openrouter|ollama|gmail|redis/i);
  });

  it("gives no contact address unless one was set when the site was built", () => {
    render(<Privacy />);
    expect(screen.queryByRole("link", { name: /@/ })).toBeNull();
    expect(screen.getByText("Questions about this page: ask whoever runs this site.")).toBeInTheDocument();
  });

  it("says what is kept of a sign-up that waits for its code", () => {
    render(<Privacy />);
    expect(screen.getByText(/it first emails a code to that address, and makes the account when you type the code/)).toBeInTheDocument();
    expect(screen.getByText(/A sign-up that is never finished is deleted once it is an hour old/)).toBeInTheDocument();
  });

  it("says that conversations are saved on the server, who can read them, and what deleting one leaves", () => {
    render(<Privacy />);
    expect(screen.getByText(/^The server saves your conversations with your account/)).toBeInTheDocument();
    expect(screen.getByText(/^Whoever runs the server can read them in its database/)).toBeInTheDocument();
    expect(screen.getByText(/It keeps only its reference number and when you deleted it/)).toBeInTheDocument();
    expect(screen.getByText(/^The server deletes your account, your conversations, your private files/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/does not save your questions/);
  });

  it("says that people can delete their own account, and what that does not reach", () => {
    render(<Privacy />);
    expect(screen.getByText("Delete your account: “Delete my account” on the Account page.")).toBeInTheDocument();
    expect(screen.getByText(/It does not reach the server’s log, or backups/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/no way to do this/);
  });

  it("shows the address set in NEXT_PUBLIC_CONTACT_EMAIL", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", ADDRESS);
    render(<Privacy />);
    expect(screen.getByRole("link", { name: ADDRESS })).toHaveAttribute("href", `mailto:${ADDRESS}`);
    expect(screen.queryByText(/ask whoever runs this site/)).toBeNull();
  });

  it("takes a blank address for none", () => {
    vi.stubEnv("NEXT_PUBLIC_CONTACT_EMAIL", "  ");
    render(<Privacy />);
    expect(screen.queryByRole("link", { name: /@/ })).toBeNull();
    expect(screen.getByText("Questions about this page: ask whoever runs this site.")).toBeInTheDocument();
  });

  it.each([
    [true, "This server requires sign-in."],
    [false, "This server does not require sign-in."],
  ])("says what the server says about sign-in (required: %s)", async (required, said) => {
    mocks.getProviders.mockResolvedValue(providers(required));
    render(<Privacy />);
    expect(await screen.findByText(said)).toBeInTheDocument();
  });

  it("says nothing about sign-in when the server cannot be reached", async () => {
    mocks.getProviders.mockRejectedValue(new Error("offline"));
    render(<Privacy />);
    await waitFor(() => expect(mocks.getProviders).toHaveBeenCalled());
    expect(screen.queryByText(/This server (does not )?require/)).toBeNull();
  });
});

describe("getting to it", () => {
  it("is open to visitors who are not signed in", () => {
    render(<AppFrame>privacy text</AppFrame>);
    expect(screen.getByText("privacy text")).toBeInTheDocument();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("while app pages still send them to sign in", () => {
    mocks.path = "/library";
    render(<AppFrame>files</AppFrame>);
    expect(screen.queryByText("files")).toBeNull();
    expect(mocks.replace).toHaveBeenCalledWith("/login?next=%2Flibrary");
  });

  it.each([
    ["the home page", "/", HomePage],
    ["sign-in", "/login", LoginPage],
    ["sign-up", "/signup", SignupPage],
  ])("is linked from %s", (_, path, Page) => {
    mocks.path = path;
    render(<Page />);
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
  });
});
