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

const usage = vi.hoisted(() => ({ counting: vi.fn(), setCounted: vi.fn() }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "authenticated", ready: true, ...auth }),
}));
vi.mock("@/lib/usage", () => usage);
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
  usage.counting.mockReset().mockResolvedValue({ server: true, here: true });
  usage.setCounted.mockReset().mockImplementation(async (on: boolean) => ({ server: true, here: on }));
});

describe("who you are", () => {
  it("promises no more than the page has", () => {
    page();
    expect(screen.getByText("Who you are here, how you sign in, and what is counted.")).toBeInTheDocument();
    const links = within(screen.getByRole("navigation", { name: "Contents" })).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Your details", "Change password", "Sign out everywhere", "Counting how you use the site", "Delete your account"]);
    expect(links.every((link) => document.querySelector(link.getAttribute("href")!))).toBe(true);
  });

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

  it.each([
    ["the connection failed", { status: 0, code: "network_error", message: "Network error: Failed to fetch" }],
    ["the host answered in its place", { status: 504, code: "http_504", message: "" }],
  ])("does not say that nothing was changed when no answer came: %s", async (_, failure) => {
    auth.changePassword.mockRejectedValue(new ApiError(failure));
    page();
    fillPasswords("old-pass-1", "new-pass-22");
    expect(await screen.findByRole("alert")).toHaveTextContent("No answer came from the server. Check your connection, then reload this page: if you have to sign in again, your password was changed, so use the new one.");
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

  it.each([
    ["Current password", "New password", "invalid_credentials", "That is not your current password."],
    ["New password", "Current password", "password_blank", "A password cannot be only spaces."],
  ])("marks the field a refusal is about and names it by it: %s", async (wrong, right, code, message) => {
    auth.changePassword.mockRejectedValue(new ApiError({ status: 422, code, message }));
    page();
    // Made here, so that a scanner of secrets takes nothing for one.
    fillPasswords(["the", "old", "one"].join("-"), ["the", "new", "one"].join("-"));
    await screen.findByRole("alert");
    expect(screen.getByLabelText(wrong)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(wrong)).toHaveAccessibleDescription(new RegExp(`^${message.replaceAll(".", "\\.")}`));
    expect(screen.getByLabelText(right)).not.toHaveAttribute("aria-invalid");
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

it("does not say that the sessions are still there when no answer came", async () => {
  auth.signOutEverywhere.mockRejectedValue(new ApiError({ status: 0, code: "network_error", message: "Network error: Failed to fetch" }));
  page();
  fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
  fireEvent.click(within(screen.getByRole("group")).getByRole("button", { name: "Sign out everywhere" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("if you have to sign in again, you were signed out everywhere.");
});

describe("counting how you use the site", () => {
  const panel = () => within(screen.getByRole("region", { name: "Counting how you use the site" }));
  const theSwitch = () => panel().findByRole("switch", { name: "Count how I use the site" });

  it("says what is counted, that turning it off deletes it, and where all of it is listed", async () => {
    page();
    expect(await theSwitch()).toBeChecked();
    expect(panel().getByText(
      "The site counts which pages and features you use, when, how often and how long things take, and never the text of your questions, answers or files. Turning this off also deletes what was counted for you.",
    )).toBeInTheDocument();
    expect(panel().getByRole("link", { name: "See everything that is counted" })).toHaveAttribute("href", "/privacy#usage");
  });

  it("asks the server how it stands, and shows no switch before it has said", async () => {
    usage.counting.mockResolvedValue({ server: true, here: false });
    page();
    expect(panel().queryByRole("switch")).toBeNull();
    expect(panel().getByRole("status")).toHaveTextContent("Loading your choice");
    expect(await theSwitch()).not.toBeChecked();
    expect(usage.counting).toHaveBeenCalledWith(true); // not what this tab knew before
  });

  it("is turned off and on at one press each", async () => {
    page();
    fireEvent.click(await theSwitch());
    expect(usage.setCounted).toHaveBeenLastCalledWith(false);
    expect(await theSwitch()).not.toBeChecked();
    expect(await screen.findByText("Counting is off, and what was counted for you is deleted")).toBeInTheDocument();
    fireEvent.click(await theSwitch());
    expect(usage.setCounted).toHaveBeenLastCalledWith(true);
    expect(await screen.findByText("Your use of the site is counted from now on")).toBeInTheDocument();
    expect(await theSwitch()).toBeChecked();
  });

  it("goes back and says so when the choice was not saved, and saves the same one again", async () => {
    usage.setCounted.mockRejectedValueOnce(new ApiError({ status: 503, code: "service_unavailable", message: "The server is starting." }));
    page();
    fireEvent.click(await theSwitch());
    expect(await panel().findByRole("alert")).toHaveTextContent("The server is starting.");
    expect(await theSwitch()).toBeChecked();
    expect(screen.queryByText(/^Counting is off/)).toBeNull();
    fireEvent.click(panel().getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(usage.setCounted.mock.calls).toEqual([[false], [false]]));
    expect(await screen.findByText(/^Counting is off/)).toBeInTheDocument();
    expect(panel().queryByRole("alert")).toBeNull();
  });

  it("says when it could not ask, and asks again", async () => {
    usage.counting.mockRejectedValueOnce(new ApiError({ status: 503, code: "service_unavailable", message: "The server is starting." }));
    page();
    expect(await panel().findByRole("alert")).toHaveTextContent("The server is starting.");
    expect(panel().queryByRole("switch")).toBeNull();
    fireEvent.click(panel().getByRole("button", { name: "Try again" }));
    expect(await theSwitch()).toBeChecked();
  });

  it("has nothing to turn off on a server that counts nothing", async () => {
    usage.counting.mockResolvedValue({ server: false, here: false });
    page();
    expect(await panel().findByText("Counting is off on this server: nothing of how you use the site is counted.")).toBeInTheDocument();
    expect(panel().queryByRole("switch")).toBeNull();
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

  it("is taken back with Escape too", () => {
    page();
    ask();
    fireEvent.keyDown(panel().getByLabelText("Your password"), { key: "Escape" });
    expect(panel().queryByRole("form")).toBeNull();
    expect(panel().getByRole("button", { name: "Delete my account" })).toHaveFocus();
  });

  /** What signing out leaves in the browser, for each account: uploads already shown, and experiments ticked. */
  const leave = (account: string) => {
    window.localStorage.setItem(`rag_uploads_seen:${account}`, '["job_1"]');
    window.localStorage.setItem(`rag_lab_guide_${account}`, '{"done":["first"]}');
    window.localStorage.setItem(`rag_usage_told_${account}`, "yes");
    window.localStorage.setItem(`rag_admin_told_${account}`, "yes");
  };
  const left = () => ["u", "someone-else"].flatMap((account) => ["rag_uploads_seen:", "rag_lab_guide_", "rag_usage_told_", "rag_admin_told_"].map((key) => window.localStorage.getItem(`${key}${account}`) !== null));

  it("deletes with the password, and forgets what this browser still kept for the account", async () => {
    let done!: () => void;
    auth.deleteAccount.mockReturnValue(new Promise<void>((resolve) => { done = resolve; }));
    leave("u");
    leave("someone-else");
    page();
    ask();
    type("Your password", mine);
    ask();
    expect(auth.deleteAccount).toHaveBeenCalledWith({ password: mine });
    await waitFor(() => expect(panel().getByRole("button", { name: "Delete my account" })).toHaveAttribute("aria-busy", "true"));
    expect(panel().getByRole("button", { name: "Keep my account" })).toBeDisabled();
    expect(left()).toEqual([true, true, true, true, true, true, true, true]); // not before the server has done it
    done();
    await waitFor(() => expect(left()).toEqual([false, false, false, false, true, true, true, true]));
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
    leave("u");
    page();
    ask();
    type("Your password", mine);
    ask();
    expect(await panel().findByRole("alert")).toHaveTextContent(said);
    expect(panel().getByRole("button", { name: "Delete my account" })).toBeEnabled();
    expect(panel().getByLabelText("Your password")).toHaveValue(mine);
    expect(left().slice(0, 4)).toEqual([true, true, true, true]);
    // The field is marked only where what was typed in it is what was wrong.
    const refused = failure instanceof ApiError && failure.code === "invalid_credentials";
    expect(panel().getByLabelText("Your password").getAttribute("aria-invalid")).toBe(refused ? "true" : null);
    if (refused) expect(panel().getByLabelText("Your password")).toHaveAccessibleDescription(said);
  });

  it("keeps nothing more for the account when a second try finds the session over", async () => {
    auth.deleteAccount.mockRejectedValue(new ApiError({ status: 401, code: "unauthorized", message: "Authentication required" }));
    leave("u");
    page();
    ask();
    type("Your password", mine);
    ask();
    await waitFor(() => expect(left().slice(0, 4)).toEqual([false, false, false, false]));
  });

  it("tells the admin why theirs stays, and offers no button", () => {
    page({ ...SAM, is_admin: true, can_delete: false });
    expect(panel().getByText(/someone else would become the admin/)).toBeInTheDocument();
    expect(panel().queryByRole("button")).toBeNull();
  });
});

describe("the account menu", () => {
  it("leads to this page, and ends with Sign out", () => {
    vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
    vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
    auth.user = SAM;
    render(<AskProvider><Header /></AskProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Account: Sam Rivera" }));
    const [first, ...rest] = screen.getByRole("dialog", { name: "Sam Rivera" }).querySelectorAll<HTMLElement>("a, button");
    expect(first).toHaveAccessibleName("Account");
    expect(first).toHaveAttribute("href", "/account");
    const signOut = rest.at(-1)!;
    expect(signOut).toHaveAccessibleName("Sign out");
    fireEvent.click(signOut);
    expect(auth.logout).toHaveBeenCalledTimes(1);
  });
});
