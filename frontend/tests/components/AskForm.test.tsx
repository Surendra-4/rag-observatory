import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ListRoute from "@/app/findings/page";
import { PostPage } from "@/components/findings/PostPage";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { AskForm, SENT } from "@/components/newsletter/AskForm";
import { POSTS } from "@/content/findings";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { expectAccessible } from "../setup/accessible";
import { held, json, standInForFetch, type Sent } from "../unit/studyServer";

const reader = vi.hoisted(() => ({ ready: true, status: "anonymous" }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => reader }));
const place = vi.hoisted(() => ({ path: "/about" }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), usePathname: () => place.path }));

const PROVIDERS = { password: true, google: false, github: false, auth_required: true, newsletter: true, request_id: "r" };

let sent: Sent[];
let answer: () => Response | object | Promise<Response | object>;
/** Whether a part of the page counts as near the screen, which is when the form asks about the server. */
let near: boolean;

beforeEach(() => {
  Object.assign(reader, { ready: true, status: "anonymous" });
  place.path = "/about";
  near = true;
  answer = () => json({ request_id: "r" }, 202);
  sent = standInForFetch(({ path }) => (path.endsWith("/auth/providers") ? PROVIDERS : answer()));
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly seen: (entries: { isIntersecting: boolean; target: Element }[]) => void) {}
    observe(target: Element) { if (near) queueMicrotask(() => this.seen([{ isIntersecting: true, target }])); }
    unobserve() {}
    disconnect() {}
  });
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  noteWhatTheServerSays({});
  vi.unstubAllGlobals();
});

const offered = () => noteWhatTheServerSays({ newsletter: true });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
const heading = () => screen.queryByRole("heading", { level: 2, name: "New findings by mail" });
const address = () => screen.getByLabelText("Your email address");
const button = () => screen.getByRole("button", { name: "Send me new findings" });
const posted = () => sent.filter(({ path }) => path === "/api/v1/newsletter/ask");

async function ask(what = "ada@example.com") {
  offered();
  render(<AskForm />);
  fireEvent.change(address(), { target: { value: what } });
  await act(async () => { fireEvent.click(button()); });
  await settle();
}

describe("the form to ask for new findings", () => {
  // The first of these tests: nothing has told the page about the server yet.
  it("asks the server whether it mails findings only when its place comes near, and shows once it says so", async () => {
    vi.resetModules();
    const fresh = await import("@/components/newsletter/AskForm");
    near = false;
    const far = render(<fresh.AskForm />);
    await settle();
    expect(sent).toEqual([]);
    expect(heading()).toBeNull();
    far.unmount();
    near = true;
    render(<><fresh.AskForm /><fresh.AskForm /></>);
    await waitFor(() => expect(screen.getAllByRole("heading", { level: 2, name: "New findings by mail" })).toHaveLength(2));
    expect(sent.map(({ path }) => path)).toEqual(["/api/v1/auth/providers"]); // two places, one question
  });

  it("is shown only where the server says that it mails findings", async () => {
    noteWhatTheServerSays({});
    render(<AskForm />);
    await settle();
    expect(heading()).toBeNull();
    expect(sent).toEqual([]);
    act(offered);
    expect(heading()).toBeInTheDocument();
  });

  it.each(["authenticated", "loading"])("is never shown while the reader is %s, and nothing is asked for it", async (status) => {
    reader.status = status;
    offered();
    render(<AskForm />);
    await settle();
    expect(heading()).toBeNull();
    expect(screen.queryByLabelText("Your email address")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("is not in the page as the server sends it", () => {
    offered();
    expect(renderToString(<AskForm />)).not.toContain("New findings by mail");
  });

  it("says who it is for, what comes and how to stop it, and leads to the Privacy page", () => {
    offered();
    render(<AskForm />);
    expect(screen.getByText("When I publish a finding, I mail it to you. A few a month at most.")).toBeInTheDocument();
    expect(screen.getByText(/^For people of 16 and over\. Nothing is sent until you press the button in the first mail\. Every mail has a link to stop them\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy#mail");
    expect(address()).toHaveAttribute("type", "email");
    expect(address()).toBeRequired();
  });

  it("sends the address once, and then says to look in the mail, whatever the server had", async () => {
    const wait = held<Response>();
    answer = () => wait.promise;
    offered();
    render(<AskForm />);
    fireEvent.change(address(), { target: { value: "ada@example.com" } });
    fireEvent.click(button());
    fireEvent.click(button());
    fireEvent.submit(button().closest("form")!);
    await settle();
    expect(posted().map(({ method, body }) => [method, body])).toEqual([["POST", { email: "ada@example.com" }]]);
    await act(async () => { wait.give(json({ request_id: "r" }, 202)); });
    await settle();
    const said = screen.getByText(SENT);
    expect(SENT).toBe("Check your mail and press the button in it. If nothing comes, look in spam.");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveFocus();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(heading()).toBeInTheDocument();
  });

  it("keeps nothing in the browser: no storage and no cookie", async () => {
    await ask();
    expect(screen.getByText(SENT)).toBeInTheDocument();
    expect([window.localStorage.length, window.sessionStorage.length, document.cookie]).toEqual([0, 0, ""]);
  });

  it.each([
    [451, "not_offered_here", "New findings by mail are not offered where you are. The feed of the Findings works everywhere."],
    [429, "too_many_requests", "Too many attempts. Try again in 12 minutes."],
    [503, "mail_cap", "Too many sign-ups today. Try again tomorrow."],
  ])("shows the server’s words for a %i, and keeps what was typed", async (status, code, message) => {
    answer = () => json({ code, message, request_id: "r" }, status);
    await ask();
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText(SENT)).toBeNull();
    expect(address()).toHaveValue("ada@example.com");
  });

  it("says in words for people that the server does not take something for an address", async () => {
    answer = () => json({ code: "validation_error", message: "Request validation failed", request_id: "r" }, 422);
    await ask("ada@localhost");
    expect(screen.getByRole("alert")).toHaveTextContent("That does not look like an email address. Check it and try again.");
    expect(screen.queryByText("Request validation failed")).toBeNull();
    // The field the words are about is marked, and named by them.
    expect(address()).toHaveAttribute("aria-invalid", "true");
    expect(address()).toHaveAccessibleDescription("That does not look like an email address. Check it and try again.");
  });

  it("says in its own words where the server gave none", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    answer = () => new Response("<html>bad gateway</html>", { status: 502 });
    await ask();
    expect(screen.getByRole("alert")).toHaveTextContent("We can’t say whether your address arrived. Please try again.");
  });

  it("breaks none of the rules of accessibility that a program can tell, before the press and after it", async () => {
    offered();
    render(<AskForm />);
    await expectAccessible();
    fireEvent.change(address(), { target: { value: "ada@example.com" } });
    await act(async () => { fireEvent.click(button()); });
    await settle();
    await expectAccessible();
  });
});

describe("where the form stands", () => {
  beforeEach(offered);

  it.each(["/about", "/", "/learn", "/privacy"])("is in the foot of the page at %s", (path) => {
    place.path = path;
    render(<SiteFooter />);
    expect(within(screen.getByRole("contentinfo")).getByRole("heading", { name: "New findings by mail" })).toBeInTheDocument();
    // The Privacy page has a part named as the title is: the form's region is told from it by a name of its own.
    expect(screen.getByRole("region", { name: "Sign up for new findings" })).toContainElement(heading());
  });

  it.each(["/findings", "/findings/chunk-size", "/newsletter/confirm", "/newsletter/stop"])("is not in the foot of %s, which has its own or needs none", (path) => {
    place.path = path;
    render(<SiteFooter />);
    expect(heading()).toBeNull();
  });

  it("stands under the list of findings, once", () => {
    place.path = "/findings";
    render(<ListRoute />);
    const [form] = screen.getAllByRole("button", { name: "Send me new findings" });
    expect(screen.getAllByRole("button", { name: "Send me new findings" })).toHaveLength(1);
    expect(screen.getByRole("list").compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("stands at the end of a post, outside the article, which the Markdown copy is held against", () => {
    render(<PostPage post={POSTS[0]} />);
    const article = document.querySelector("article")!;
    expect(article).not.toContainElement(button());
    expect(article.compareDocumentPosition(button()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Send me new findings" })).toHaveLength(1);
  });
});
