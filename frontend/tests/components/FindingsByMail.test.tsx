import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPage } from "@/components/account/AccountPage";
import { ToastProvider } from "@/components/ui/Toast";
import type { AuthUser } from "@/lib/api";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { expectAccessible } from "../setup/accessible";
import { held, json, standInForFetch, type Sent } from "../unit/studyServer";

const auth = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ status: "authenticated", ready: true, ...auth }) }));
vi.mock("@/lib/usage", () => ({ counting: async () => ({ server: false, here: false }), setCounted: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/account", useRouter: () => ({ replace: () => {}, push: () => {} }) }));

const ADA: AuthUser = { id: "u", email: "ada@example.com", name: "Ada", provider: "google", email_verified: true, is_admin: false, has_password: false };

let sent: Sent[];
let state: "none" | "pending" | "confirmed";
let answer: ((sent: Sent) => Response | object | Promise<Response | object>) | null;

beforeEach(() => {
  auth.user = ADA;
  state = "none";
  answer = null;
  sent = standInForFetch((one) => {
    if (one.path.endsWith("/auth/providers")) return { password: true, google: true, github: false, auth_required: true, newsletter: true, request_id: "r" };
    if (answer) return answer(one);
    if (one.method === "PUT") state = (one.body as { on: boolean }).on ? "confirmed" : "none";
    return { state, request_id: "r" };
  });
});
afterEach(() => {
  noteWhatTheServerSays({});
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const panel = () => within(screen.getByRole("region", { name: "New findings by mail" }));
const toggle = () => panel().getByRole("switch", { name: "Mail me new findings" });
const puts = () => sent.filter(({ method }) => method === "PUT").map(({ path, body }) => [path, body]);

async function page(offered = true) {
  if (offered) noteWhatTheServerSays({ newsletter: true });
  else noteWhatTheServerSays({});
  render(<ToastProvider><AccountPage /></ToastProvider>);
  await settle();
}

describe("new findings by mail on the Account page", () => {
  it("is there only where the server mails findings, and in the list of parts there", async () => {
    await page(false);
    expect(screen.queryByRole("region", { name: "New findings by mail" })).toBeNull();
    expect(sent.filter(({ path }) => path.endsWith("/mine"))).toEqual([]);
    act(() => noteWhatTheServerSays({ newsletter: true }));
    await settle();
    expect(panel().getByRole("switch")).toBeInTheDocument();
    const links = within(screen.getByRole("navigation", { name: "Contents" })).getAllByRole("link").map((link) => link.textContent);
    expect(links).toEqual(["Your details", "Sign out everywhere", "Counting how you use the site", "New findings by mail", "Delete your account"]);
    expect(document.querySelector("#new-findings")).not.toBeNull();
    // It stands after the counting, as the contract says.
    const titles = screen.getAllByRole("heading", { level: 2 }).map((title) => title.textContent);
    expect(titles.indexOf("New findings by mail")).toBe(titles.indexOf("Counting how you use the site") + 1);
  });

  it("says where they go, how many, how to stop them and for whom", async () => {
    await page();
    expect(panel().getByText(/^Sent to/)).toHaveTextContent("Sent to ada@example.com. A few a month at most. Stop them here or with the link in any of them. For people of 18 and over.");
  });

  it.each([["none", false, "Off"], ["pending", true, "Waiting"], ["confirmed", true, "On"]] as const)("shows %s as it is", async (now, on, word) => {
    state = now;
    await page();
    expect(toggle()).toHaveAttribute("aria-checked", String(on));
    expect(panel().getByText(word)).toBeInTheDocument();
    expect(panel().queryByText("Check your mail and press the button in it.") !== null).toBe(now === "pending");
  });

  it("turns them on and off with a PUT at once", async () => {
    await page();
    await act(async () => { fireEvent.click(toggle()); });
    await settle();
    expect(puts()).toEqual([["/api/v1/newsletter/mine", { on: true }]]);
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("New findings come to you by mail from now on")).toBeInTheDocument();
    await act(async () => { fireEvent.click(toggle()); });
    await settle();
    expect(puts().at(-1)).toEqual(["/api/v1/newsletter/mine", { on: false }]);
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("You get no more mails about new findings")).toBeInTheDocument();
  });

  it("asks an account whose address is not confirmed to press the button in the mail", async () => {
    auth.user = { ...ADA, email_verified: false };
    const wait = held<object>();
    await page();
    answer = ({ method }) => (method === "PUT" ? wait.promise : { state, request_id: "r" });
    await act(async () => { fireEvent.click(toggle()); });
    expect(panel().getByText("Check your mail and press the button in it.")).toBeInTheDocument(); // at once, as the server will say
    await act(async () => { wait.give({ state: "pending", request_id: "r" }); });
    await settle();
    expect(panel().getByText("Check your mail and press the button in it.")).toHaveAttribute("role", "status");
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText("New findings come to you by mail from now on")).toBeNull();
  });

  it("puts the switch back where the choice was not saved, says why in the server’s words, and saves it again on request", async () => {
    await page();
    answer = () => json({ code: "mail_cap", message: "Too many sign-ups today. Try again tomorrow.", request_id: "r" }, 503);
    await act(async () => { fireEvent.click(toggle()); });
    await settle();
    expect(toggle()).toHaveAttribute("aria-checked", "false");
    expect(panel().getByRole("alert")).toHaveTextContent("Your choice was not saved");
    expect(panel().getByRole("alert")).toHaveTextContent("Too many sign-ups today. Try again tomorrow.");
    answer = null;
    await act(async () => { fireEvent.click(panel().getByRole("button", { name: "Try again" })); });
    await settle();
    expect(puts()).toHaveLength(2);
    expect(toggle()).toHaveAttribute("aria-checked", "true");
    expect(panel().queryByRole("alert")).toBeNull();
  });

  it("says when it could not be found out, and asks again", async () => {
    answer = () => json({ code: "internal_error", message: "Something went wrong on the server.", request_id: "r" }, 500);
    await page();
    expect(panel().getByRole("alert")).toHaveTextContent("It could not be found out whether new findings are mailed to you");
    expect(panel().queryByRole("switch")).toBeNull();
    answer = null;
    await act(async () => { fireEvent.click(panel().getByRole("button", { name: "Try again" })); });
    await settle();
    expect(toggle()).toHaveAttribute("aria-checked", "false");
  });

  it("breaks none of the rules of accessibility that a program can tell", async () => {
    state = "pending";
    await page();
    await expectAccessible(screen.getByRole("region", { name: "New findings by mail" }));
  });
});
