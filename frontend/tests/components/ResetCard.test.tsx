import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getProviders: vi.fn(), resetRequest: vi.fn(), resetConfirm: vi.fn(), address: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.address) }));
vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...real, authApi: { ...real.authApi, getProviders: mocks.getProviders, resetRequest: mocks.resetRequest, resetConfirm: mocks.resetConfirm } };
});

import { ResetCard } from "@/components/auth/ResetCard";
import { ApiError } from "@/lib/api";
import { UNREACHABLE } from "@/lib/api/client";
import { getToken, setToken } from "@/lib/auth/token";

const offline = () => new ApiError({ status: 0, code: "network_error", message: UNREACHABLE });
const send = () => {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ann@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Send the link" }));
};
const onItsWay = () => screen.queryByText(/a link to set a new password is on its way/);

beforeEach(() => {
  mocks.address = "";
  for (const mock of [mocks.getProviders, mocks.resetRequest, mocks.resetConfirm]) mock.mockReset();
  mocks.getProviders.mockResolvedValue({ password_reset: true });
  mocks.resetRequest.mockResolvedValue({ message: "If an account exists for that email, a reset link has been sent." });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("asking for a link to set a new password", () => {
  it("says that one is on its way if the address has an account, and not whether it has", async () => {
    render(<ResetCard />);
    send();
    await waitFor(() => expect(onItsWay()).toHaveTextContent("If ann@example.com has an account, a link to set a new password is on its way."));
    expect(mocks.resetRequest.mock.calls).toEqual([["ann@example.com"]]);
    // The form is gone, so the keyboard and a screen reader are at what came of it.
    const title = screen.getByRole("heading", { name: "Check your email" });
    expect(title).toHaveFocus();
    expect(title).toHaveAccessibleDescription(/^If ann@example\.com ?has an account/);
  });

  it.each([
    ["there is no connection", offline(), UNREACHABLE],
    ["there were too many", new ApiError({ status: 429, code: "rate_limited", message: "Too many tries. Try again in 12 minutes." }), "Too many tries. Try again in 12 minutes."],
    ["the server fails", new ApiError({ status: 500, code: "internal_error", message: "Something went wrong on the server." }), "Something went wrong on the server."],
    ["its host answers in its place", new ApiError({ status: 504, code: "http_504", message: "The server took too long. Try again with less text at once." }), "We can’t say whether a link is on its way. Please try again."],
  ])("does not say so when %s, and can be tried again", async (_, failure, words) => {
    mocks.resetRequest.mockRejectedValueOnce(failure);
    render(<ResetCard />);
    send();
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(onItsWay()).toBeNull();
    expect(screen.getByLabelText("Email")).toHaveValue("ann@example.com");
    send();
    await waitFor(() => expect(onItsWay()).not.toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is not offered by a server that cannot send one", async () => {
    mocks.getProviders.mockResolvedValue({ password_reset: false });
    render(<ResetCard />);
    expect(await screen.findByText(/This server can’t send password reset emails yet/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });

  it("finds that out when the link is asked for, if the server did not say before", async () => {
    mocks.getProviders.mockRejectedValueOnce(offline()).mockRejectedValueOnce(offline()).mockResolvedValue({ password_reset: false });
    render(<ResetCard />);
    await waitFor(() => expect(mocks.getProviders).toHaveBeenCalledTimes(1));
    send();
    expect(await screen.findByRole("alert")).toHaveTextContent(UNREACHABLE);
    send();
    expect(await screen.findByText(/This server can’t send password reset emails yet/)).toBeInTheDocument();
    expect(mocks.resetRequest).not.toHaveBeenCalled();
  });
});

const save = () => {
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: ["made", "up", "word"].join("-") } });
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));
};

it.each([["nobody", null], ["someone else", "their own token"]])("a new password says whose it is and signs nobody in, with %s signed in: the link may be another person's", async (_, before) => {
  setToken(before);
  mocks.address = "token=abc";
  mocks.resetConfirm.mockResolvedValue({ access_token: "the token of the link's owner", user: { email: "owner@example.com" } });
  render(<ResetCard />);
  save();
  expect(await screen.findByRole("heading", { name: "Your password is changed" })).toBeInTheDocument();
  expect(screen.getByText("owner@example.com")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  expect(getToken()).toBe(before);
  setToken(null);
});

describe("a link that does not work any more", () => {
  it.each([
    ["used already", "invalid_reset", "The new password was not saved: this link was used already, or is not the newest one we sent. Enter your email and we’ll send you a new one."],
    ["too old", "expired_reset", "The new password was not saved: this link is too old. Enter your email and we’ll send you a new one."],
  ])("says so when it is %s, and sends a new one from there", async (_, code, words) => {
    mocks.address = "token=abc";
    mocks.resetConfirm.mockRejectedValue(new ApiError({ status: 400, code, message: "In the server's words." }));
    render(<ResetCard />);
    save();
    expect(await screen.findByRole("heading", { name: "This link no longer works" })).toBeInTheDocument();
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByLabelText("Email")).toHaveFocus();
    expect(screen.getByLabelText("Email")).toHaveAccessibleDescription(words); // read out to whoever is taken there
    send();
    await waitFor(() => expect(onItsWay()).toHaveTextContent("If ann@example.com has an account"));
    expect(mocks.resetRequest.mock.calls).toEqual([["ann@example.com"]]);
  });

  it("offers none where the server cannot send one, and still says what was wrong", async () => {
    mocks.address = "token=abc";
    mocks.getProviders.mockResolvedValue({ password_reset: false });
    mocks.resetConfirm.mockRejectedValue(new ApiError({ status: 400, code: "expired_reset", message: "This reset link has expired." }));
    render(<ResetCard />);
    save();
    expect(await screen.findByText(/^The new password was not saved: this link is too old\. This server can’t send password reset emails yet\./)).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
  });
});

it("the way back to signing in takes along where they were going, if that is a place on this site", () => {
  mocks.address = "next=%2Ffiles";
  const { unmount } = render(<ResetCard />);
  expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "/login?next=%2Ffiles");
  unmount();
  mocks.address = `next=${encodeURIComponent("//evil.example")}`;
  render(<ResetCard />);
  expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "/login");
});

it("a new password that was not saved says why, and a mistake of the page's own goes to the console", async () => {
  mocks.address = "token=abc";
  const mistake = new TypeError("x is not a function");
  mocks.resetConfirm.mockRejectedValueOnce(new ApiError({ status: 400, code: "bad_token", message: "That link has run out." })).mockRejectedValueOnce(mistake);
  render(<ResetCard />);
  save();
  expect(await screen.findByText("That link has run out.")).toBeInTheDocument();
  save();
  expect(await screen.findByText("Your password couldn’t be changed. Please try again.")).toBeInTheDocument();
  expect(vi.mocked(console.error).mock.calls).toEqual([[mistake]]);
});
