import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConfirmRoute, { metadata as confirmHead } from "@/app/newsletter/confirm/page";
import StopRoute, { metadata as stopHead } from "@/app/newsletter/stop/page";
import sitemap from "@/app/sitemap";
import { kindOf } from "@/components/layout/rooms";
import { countedPage } from "@/components/layout/useCountedPages";
import { PAGES, pageAt } from "@/lib/pageErrors";
import { expectAccessible } from "../setup/accessible";
import { codeIn } from "../setup/appCode";
import { held, json, standInForFetch, type Sent } from "../unit/studyServer";

const address = vi.hoisted(() => ({ query: "t=abc" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(address.query), usePathname: () => "/newsletter/confirm" }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ ready: true, status: "anonymous" }) }));

let sent: Sent[];
let answer: () => Response | object | Promise<Response | object>;

/** What a mail's link carries: made up at each run. */
const token = () => crypto.randomUUID().replaceAll("-", "");

beforeEach(() => {
  address.query = `t=${token()}`;
  answer = () => ({ state: "confirmed", request_id: "r" });
  sent = standInForFetch(() => answer());
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); await settle(); };
const tokenInAddress = () => new URLSearchParams(address.query).get("t");

const PAGES_FROM_A_MAIL = [
  {
    path: "/newsletter/confirm", Route: ConfirmRoute, head: confirmHead, title: "Confirm your sign-up", button: "Yes, send me new findings",
    post: "/api/v1/newsletter/confirm", done: "Done. You get the next finding by mail.",
  },
  {
    path: "/newsletter/stop", Route: StopRoute, head: stopHead, title: "Stop the mails about new findings?", button: "Stop them",
    post: "/api/v1/newsletter/stop",
    done: "Done. You get no more of these mails. A code to sign up, or a link for a new password, still comes when you ask for one.",
  },
];

describe.each(PAGES_FROM_A_MAIL)("the page at $path", ({ path, Route, head, title, button, post, done }) => {
  it("changes nothing on arrival: only the press sends the token, by POST", async () => {
    render(<Route />);
    await settle();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(title);
    expect(sent).toEqual([]);
    await press(button);
    expect(sent.map(({ method, path, body, authorization }) => [method, path, body, authorization])).toEqual([["POST", post, { token: tokenInAddress() }, undefined]]);
  });

  it("says that it is done once the server has done it, and takes the reader there", async () => {
    render(<Route />);
    await press(button);
    const said = screen.getByText(done);
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveFocus();
    expect(screen.queryByRole("button", { name: button })).toBeNull();
  });

  it("sends once however often the button is pressed", async () => {
    const wait = held<object>();
    answer = () => wait.promise;
    render(<Route />);
    const pressed = screen.getByRole("button", { name: button });
    fireEvent.click(pressed);
    fireEvent.click(pressed);
    await settle();
    expect(sent).toHaveLength(1);
    await act(async () => { wait.give({ request_id: "r" }); });
  });

  it("says calmly that a link without its token does not work, and asks the server nothing", async () => {
    address.query = "";
    render(<Route />);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/^This link does not work\./);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("says in the server’s words why it did not go, and lets the reader press again", async () => {
    answer = () => json({ code: "too_many_requests", message: "Too many attempts. Try again in 5 minutes.", request_id: "r" }, 429);
    render(<Route />);
    await press(button);
    expect(screen.getByRole("alert")).toHaveTextContent("Too many attempts. Try again in 5 minutes.");
    answer = () => ({ request_id: "r" });
    await press(button);
    expect(screen.getByText(done)).toBeInTheDocument();
    expect(sent).toHaveLength(2);
  });

  it("is open to all, is found by no search engine, is in no sitemap, is counted nowhere and is told by its pattern when it breaks", () => {
    expect(kindOf(path)).toBe("sign-in");
    expect(head.robots).toEqual({ index: false, follow: true });
    expect(sitemap().filter(({ url }) => url.includes("newsletter"))).toEqual([]);
    expect(countedPage(path)).toBeNull();
    expect(PAGES).toContain(path);
    expect(pageAt(path)).toBe(path);
    expect(codeIn("../src").match(/^SITE_PAGES = \([\s\S]*?^\)/m)![0]).toContain(`"${path}"`);
  });

  it("breaks none of the rules of accessibility that a program can tell, before the press and after it", async () => {
    render(<Route />);
    await expectAccessible();
    await press(button);
    await expectAccessible();
  });
});

it("says that a confirming link does not work where the server cannot even read its token", async () => {
  answer = () => json({ code: "validation_error", message: "Request validation failed", request_id: "r" }, 422);
  render(<ConfirmRoute />);
  await press("Yes, send me new findings");
  expect(screen.getByRole("status")).toHaveTextContent(/^This link does not work\./);
  expect(screen.queryByText("Request validation failed")).toBeNull();
});

it("shows the server’s words for a confirming link that does not work any more, with the way to the findings", async () => {
  const words = "This link does not work any more. Ask for new findings again.";
  answer = () => json({ code: "invalid_link", message: words, request_id: "r" }, 400);
  render(<ConfirmRoute />);
  await press("Yes, send me new findings");
  expect(screen.getByRole("status")).toHaveTextContent(words);
  expect(screen.getByRole("link", { name: "Read the findings" })).toHaveAttribute("href", "/findings");
  expect(screen.queryByRole("button")).toBeNull();
});
