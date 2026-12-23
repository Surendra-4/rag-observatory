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
  deleteAccount: vi.fn(),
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
  auth.deleteAccount.mockReset();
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

describe("deleting the account", () => {
  const mine = ["made", "up", "word"].join("-");
  const panel = () => within(screen.getByRole("region", { name: "Delete your account" }));
  const ask = () => fireEvent.click(panel().getByRole("button", { name: "Delete my account" }));
  const type = (label: string, value: string) => fireEvent.change(panel().getByLabelText(label), { target: { value } });

  it("says what goes, asks for the password, and can be backed out of", () => {
    page();
    expect(panel().getByText("Deletes your account, your conversations and the files only you can search. This can’t be undone.")).toBeInTheDocument();
    ask();
    expect(panel().getByRole("form", { name: "Delete your account, your conversations and your files now?" })).toBeInTheDocument();
    expect(panel().getByLabelText("Your password")).toHaveFocus();
    type("Your password", mine);
    fireEvent.click(panel().getByRole("button", { name: "Keep my account" }));
    expect(panel().getByRole("button", { name: "Delete my account" })).toHaveFocus();
    ask();
    expect(panel().getByLabelText("Your password")).toHaveValue(""); // what was typed is not kept
    expect(auth.deleteAccount).not.toHaveBeenCalled();
  });

  it("deletes with the password, and forgets what this browser had been shown of the account's uploads", async () => {
    let done!: () => void;
    auth.deleteAccount.mockReturnValue(new Promise<void>((resolve) => { done = resolve; }));
    window.localStorage.setItem("vfr_uploads_seen:u", '["job_1"]');
    window.localStorage.setItem("vfr_uploads_seen:someone-else", '["job_2"]');
    page();
    ask();
    type("Your password", mine);
    ask();
    expect(auth.deleteAccount).toHaveBeenCalledWith({ password: mine });
    await waitFor(() => expect(panel().getByRole("button", { name: "Delete my account" })).toHaveAttribute("aria-busy", "true"));
    expect(panel().getByRole("button", { name: "Keep my account" })).toBeDisabled();
    expect(window.localStorage.getItem("vfr_uploads_seen:u")).not.toBeNull(); // not before the server has done it
    done();
    await waitFor(() => expect(window.localStorage.getItem("vfr_uploads_seen:u")).toBeNull());
    expect(window.localStorage.getItem("vfr_uploads_seen:someone-else")).not.toBeNull();
  });

  it("asks an account without a password to type its address instead", async () => {
    auth.deleteAccount.mockResolvedValue(undefined);
    page({ ...SAM, provider: "google", has_password: false });
    ask();
    expect(panel().queryByLabelText("Your password")).toBeNull();
    expect(panel().getByText("Type sam@example.com to confirm.")).toBeInTheDocument();
    type("Your email address", "sam@example.com");
    ask();
    await waitFor(() => expect(auth.deleteAccount).toHaveBeenCalledWith({ email: "sam@example.com" }));
  });

  it.each([
    [new ApiError({ status: 401, code: "invalid_credentials", message: "That is not your current password." }), "That is not your current password."],
    // It may be gone all the same, so neither says that it is not.
    [new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" }), "No answer came from the server."],
    [new ApiError({ status: 504, code: "http_504", message: "" }), "reload this page to see whether your account is still there."],
    [new Error("boom"), "Your account could not be deleted. Try again."],
  ])("says why when it fails, and lets you try again (%#)", async (failure, said) => {
    auth.deleteAccount.mockRejectedValue(failure);
    window.localStorage.setItem("vfr_uploads_seen:u", '["job_1"]');
    page();
    ask();
    type("Your password", mine);
    ask();
    expect(await panel().findByRole("alert")).toHaveTextContent(said);
    expect(panel().getByRole("button", { name: "Delete my account" })).toBeEnabled();
    expect(panel().getByLabelText("Your password")).toHaveValue(mine);
    expect(window.localStorage.getItem("vfr_uploads_seen:u")).not.toBeNull();
  });

  it("keeps nothing more for the account when a second try finds the session over", async () => {
    auth.deleteAccount.mockRejectedValue(new ApiError({ status: 401, code: "unauthorized", message: "Authentication required" }));
    window.localStorage.setItem("vfr_uploads_seen:u", '["job_1"]');
    page();
    ask();
    type("Your password", mine);
    ask();
    await waitFor(() => expect(window.localStorage.getItem("vfr_uploads_seen:u")).toBeNull());
  });

  it("tells the admin why theirs stays, and offers no button", () => {
    page({ ...SAM, is_admin: true, can_delete: false });
    expect(panel().getByText(/someone else would become the admin/)).toBeInTheDocument();
    expect(panel().queryByRole("button")).toBeNull();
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
