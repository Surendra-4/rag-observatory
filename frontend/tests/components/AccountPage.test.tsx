import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPage, signInMethod } from "@/components/account/AccountPage";
import { Header } from "@/components/layout/Header";
import { ToastProvider } from "@/components/ui/Toast";
import { ApiError, documentsApi, statusApi } from "@/lib/api";
import type { AuthUser } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";

const auth = vi.hoisted(() => ({
  user: null as unknown,
  changePassword: vi.fn(),
  signOutEverywhere: vi.fn(),
  logout: vi.fn(),
}));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "authenticated", ready: true, ...auth }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/account",
  useRouter: () => ({ replace: () => {}, push: () => {} }),
}));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

const SAM: AuthUser = { id: "u", email: "sam@example.com", name: "Sam Rivera", provider: "local", email_verified: false, is_admin: false, has_password: true };

function page(user: AuthUser = SAM) {
  auth.user = user;
  return render(<ToastProvider><AccountPage /></ToastProvider>);
}

function fillPasswords(current: string, next: string) {
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: current } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: next } });
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
}

beforeEach(() => {
  auth.changePassword.mockReset();
  auth.signOutEverywhere.mockReset();
  auth.logout.mockReset();
});

describe("who you are", () => {
  it("shows the name, the email and how you sign in", () => {
    page();
    const details = screen.getByRole("region", { name: "Your details" });
    expect(within(details).getByText("Sam Rivera")).toBeInTheDocument();
    expect(within(details).getByText("sam@example.com")).toBeInTheDocument();
    expect(within(details).getByText("Email and password")).toBeInTheDocument();
  });

  it("names the provider, and the password when the account kept one", () => {
    expect(signInMethod({ ...SAM, provider: "google", has_password: false })).toBe("Google");
    expect(signInMethod({ ...SAM, provider: "github", has_password: true })).toBe("GitHub, or email and password");
  });

  it("offers a password change only to an account with a password", () => {
    page({ ...SAM, provider: "github", has_password: false });
    expect(screen.getByText("GitHub")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Change password" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Sign out everywhere" })).toBeInTheDocument();
  });
});

describe("changing the password", () => {
  it("says so and empties the form", async () => {
    auth.changePassword.mockResolvedValue(undefined);
    page();
    fillPasswords("old-pass-1", "new-pass-22");
    await waitFor(() => expect(auth.changePassword).toHaveBeenCalledWith("old-pass-1", "new-pass-22"));
    expect(await screen.findByText("Password changed")).toBeInTheDocument();
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(screen.getByLabelText("New password")).toHaveValue("");
  });

  it("shows the server's reason in the form and keeps what was typed", async () => {
    auth.changePassword.mockRejectedValue(new ApiError({ status: 401, code: "invalid_credentials", message: "That is not your current password." }));
    page();
    fillPasswords("wrong-pass", "new-pass-22");
    expect(await screen.findByRole("alert")).toHaveTextContent("That is not your current password.");
    expect(screen.getByLabelText("Current password")).toHaveValue("wrong-pass");
  });

  it("puts a refused new password in plain words", async () => {
    // The browser counts characters differently from the server, so a short one can still get through.
    auth.changePassword.mockRejectedValue(new ApiError({ status: 422, code: "validation_error", message: "Request validation failed" }));
    page();
    fillPasswords("old-pass-1", "🔑🔑🔑🔑");
    expect(await screen.findByRole("alert")).toHaveTextContent("The new password needs at least 8 characters.");
  });

  it("says so when the new password is too long, not that it is too short", async () => {
    auth.changePassword.mockRejectedValue(new ApiError({
      status: 422, code: "validation_error", message: "Request validation failed",
      details: { errors: [{ type: "string_too_long", loc: ["body", "new_password"], msg: "String should have at most 200 characters" }] },
    }));
    page();
    fillPasswords("old-pass-1", "x".repeat(205));
    expect(await screen.findByRole("alert")).toHaveTextContent("That password is too long. Use at most 72 characters.");
  });

  it("shows both passwords when asked, with the sign-up rule under the new one", () => {
    page();
    expect(screen.getByText("At least 8 characters.")).toBeInTheDocument();
    expect(screen.getByLabelText("Current password")).toHaveAttribute("type", "password");
    fireEvent.click(screen.getByLabelText("Show passwords"));
    expect(screen.getByLabelText("Current password")).toHaveAttribute("type", "text");
    expect(screen.getByLabelText("New password")).toHaveAttribute("type", "text");
  });
});

describe("signing out everywhere", () => {
  it("asks first, and can be backed out of", () => {
    page();
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    const question = screen.getByRole("group", { name: "Sign out on every device now?" });
    expect(within(question).getByRole("button", { name: "Stay signed in" })).toHaveFocus();
    fireEvent.click(within(question).getByRole("button", { name: "Stay signed in" }));
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign out everywhere" })).toHaveFocus();
    expect(auth.signOutEverywhere).not.toHaveBeenCalled();
  });

  it("signs out on the second press and stays busy while the app moves to sign in", async () => {
    auth.signOutEverywhere.mockReturnValue(new Promise(() => {}));
    page();
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    fireEvent.click(within(screen.getByRole("group")).getByRole("button", { name: "Sign out everywhere" }));
    expect(auth.signOutEverywhere).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(within(screen.getByRole("group")).getByRole("button", { name: "Sign out everywhere" })).toHaveAttribute("aria-busy", "true"));
    expect(within(screen.getByRole("group")).getByRole("button", { name: "Stay signed in" })).toBeDisabled();
  });

  it("says why when it fails, and lets you try again", async () => {
    auth.signOutEverywhere.mockRejectedValue(new ApiError({ status: 503, code: "service_unavailable", message: "The server is busy. Try again in a minute." }));
    page();
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    fireEvent.click(within(screen.getByRole("group")).getByRole("button", { name: "Sign out everywhere" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is busy. Try again in a minute.");
    expect(within(screen.getByRole("group")).getByRole("button", { name: "Sign out everywhere" })).toBeEnabled();
  });
});

describe("the account menu", () => {
  it("has Account right above Sign out", () => {
    vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
    auth.user = SAM;
    render(<AskProvider><Header /></AskProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Account: Sam Rivera" }));
    const link = screen.getByRole("link", { name: "Account" });
    expect(link).toHaveAttribute("href", "/account");
    expect(link.nextElementSibling).toBe(screen.getByRole("button", { name: "Sign out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });
});
