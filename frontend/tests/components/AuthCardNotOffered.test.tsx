import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("error=not_offered_here"),
}));
vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const getProviders = async () => ({ google: true, github: true, password: true, auth_required: true });
  return { ...real, authApi: { ...real.authApi, getProviders, oauthStartUrl: (p: string) => `http://b/${p}` } };
});
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ login: vi.fn(), signup: vi.fn(), confirmSignup: vi.fn() }) }));

import { AuthCard } from "@/components/auth/AuthCard";

describe("a first sign-in through Google or GitHub from where accounts are not offered", () => {
  it("is told so in the server's own words, and not that the sign-in failed", async () => {
    render(<AuthCard mode="login" />);
    expect(await screen.findByText("Accounts aren’t offered where you are. How it works and Findings are still open.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Sign-in failed/);
  });

  it("uses the sentence and the code of the server", () => {
    const server = readFileSync(path.resolve(__dirname, "../../../src/where_offered.py"), "utf8");
    expect(server).toContain('CODE = "not_offered_here"');
    expect(server).toContain('ACCOUNTS = "Accounts aren’t offered where you are. How it works and Findings are still open."');
  });
});
