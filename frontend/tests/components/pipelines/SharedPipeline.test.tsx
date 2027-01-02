import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SharedRoute, { metadata } from "@/app/p/page";
import { kindOf } from "@/components/layout/rooms";
import { countedPage } from "@/components/layout/useCountedPages";
import { DEFAULTS } from "@/content/pipelines";
import sitemap from "@/app/sitemap";
import { packed } from "@/lib/pipelines/link";
import { withValue } from "@/lib/pipelines/pipeline";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { signInAs } from "../../setup/accountServer";
import { json, standInForFetch, type Sent } from "../../unit/studyServer";

const who = vi.hoisted(() => ({ status: "anonymous" as "anonymous" | "authenticated" | "loading", user: null as null | { id: string }, ready: true }));
const gone = vi.hoisted(() => vi.fn(() => { throw new Error("there is no page here"); }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => who }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/p", notFound: gone }));

const HOSTILE = "<img src=x onerror=alert(1)><script>alert(2)</script> https://evil.example/x";

let sent: Sent[];
let answer: (request: Sent) => Response | object;

beforeEach(() => {
  Object.assign(who, { status: "anonymous", user: null, ready: true });
  noteWhatTheServerSays({ pipelines: true });
  answer = ({ body }) => json({ entry: { id: "new_1", ...(body as object) } }, 201);
  sent = standInForFetch((request) => answer(request));
});
afterEach(() => {
  noteWhatTheServerSays({});
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const byHand = (body: unknown) => `#1.${Buffer.from(JSON.stringify(body)).toString("base64url")}`;
function open(hash: string) {
  window.history.replaceState(null, "", `/p${hash}`);
  return render(<main id="main" tabIndex={-1}><SharedRoute /></main>);
}
function signIn() {
  Object.assign(who, { status: "authenticated", user: { id: "ann" } });
  signInAs("ann");
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const text = () => document.body.textContent ?? "";

describe("a link that is no pipeline", () => {
  it.each([
    ["rubbish", "#1.%%%"], ["a text where a number belongs", byHand({ cutting: { size: "500" } })], ["a number out of its range", byHand({ cutting: { size: 5 } })],
    ["a wrong version", byHand({}).replace("#1.", "#9.")], ["a setting there is none of", byHand({ surprise: HOSTILE })], ["a huge value", `#1.${"A".repeat(300_000)}`],
    ["a file", byHand({ searching: { only: { documents: ["doc_1"] } } })],
  ])("says that it is damaged: %s", async (_, hash) => {
    signIn();
    open(hash);
    expect(await screen.findByRole("heading", { level: 1, name: "This link is damaged" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(text()).not.toContain("evil");
    expect(sent).toEqual([]);
  });

  it("says that the address has none where there is nothing behind it", async () => {
    open("");
    expect(await screen.findByRole("heading", { level: 1, name: "There is no pipeline in this address" })).toBeInTheDocument();
  });
});

describe("what a stranger wrote", () => {
  const theirs = byHand({
    cutting: { by: "headings", size: 1000 }, vectors: { model: HOSTILE },
    question: { abbreviations: { "<b>PTO</b>": "paid time off" } }, searching: { only: { labels: ["javascript:alert(3)"] } }, answer: { add: HOSTILE },
  });

  it("is shown as text, and makes no element, no link and no request", async () => {
    signIn();
    const { container } = open(theirs);
    await screen.findByRole("heading", { level: 1, name: "A shared pipeline" });
    expect(text()).toContain(HOSTILE);
    expect(container.querySelector("img, script, iframe, style, object, embed, form[action], base, meta, svg image")).toBeNull();
    for (const link of container.querySelectorAll("a")) expect(link.getAttribute("href")).toMatch(/^\/[a-z]/);
    expect(container.innerHTML).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(sent).toEqual([]);
    expect([localStorage.length, sessionStorage.length]).toEqual([2, 0]); // the sign-in, and that there has been one
  });

  it("is set apart from what the site says, with what it would do", async () => {
    open(theirs);
    const part = (await screen.findByRole("heading", { name: "Written by whoever made this link" })).closest("section")!;
    expect(within(part).getByText(/goes to the chat model with each of your questions and with passages of your files/)).toBeInTheDocument();
    expect(within(part).getByText(HOSTILE).tagName).toBe("BLOCKQUOTE");
  });

  it("asks the server for nothing more than a link without a word in it", async () => {
    signIn();
    const { unmount } = open(byHand({}));
    await screen.findByRole("heading", { level: 1, name: "A shared pipeline" });
    const plain = sent.length;
    unmount();
    open(theirs);
    await screen.findByRole("heading", { level: 1, name: "A shared pipeline" });
    expect(sent.length - plain).toBe(plain);
    expect(JSON.stringify(sent)).not.toContain("evil");
  });
});

describe("taking it", () => {
  const link = `#${packed(withValue(withValue(DEFAULTS, "cutting.by", "headings"), "sent.count", 5))}`;

  it("says in plain words what differs from the site's own", async () => {
    open(link);
    expect(await screen.findByText("Cut at headings, up to 500 characters")).toBeInTheDocument();
    expect(screen.getByText("Five passages sent")).toBeInTheDocument();
    expect(screen.queryByText("Written by whoever made this link")).toBeNull();
  });

  it("says so where nothing differs", async () => {
    open(byHand({}));
    expect(await screen.findByText(/does everything as the site does it/)).toBeInTheDocument();
  });

  it("is for someone with an account: a visitor finds the way in, and the pipeline does not go along in the address", async () => {
    open(link);
    await screen.findByRole("heading", { level: 1, name: "A shared pipeline" });
    expect(screen.queryByRole("button", { name: /Take/ })).toBeNull();
    const ways = screen.getAllByRole("link").map((one) => one.getAttribute("href"));
    expect(ways).toEqual(expect.arrayContaining(["/signup?next=%2Fp", "/login?next=%2Fp"]));
    expect(ways.join()).not.toContain(link.slice(3, 20));
    expect(screen.getByText(/open the link again/)).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("is still there after a sign-in that did not leave the page, and is kept in no storage", async () => {
    const { unmount } = open(link);
    fireEvent.click(await screen.findByRole("link", { name: "Sign in" }));
    expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
    unmount();
    signIn();
    open("");
    expect(await screen.findByText("Cut at headings, up to 500 characters")).toBeInTheDocument();
  });

  it("sends nothing until the press, and then the settings it has checked, under the name one gives", async () => {
    signIn();
    open(link);
    fireEvent.change(await screen.findByLabelText("Name it"), { target: { value: "From Ben" } });
    expect(sent).toEqual([]);
    fireEvent.click(button("Take this pipeline"));
    expect(await screen.findByText(/is with your pipelines now/)).toBeInTheDocument();
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(["POST /api/v1/pipelines"]);
    expect(sent[0].body).toEqual({ name: "From Ben", pipeline: { ...DEFAULTS, cutting: { ...DEFAULTS.cutting, by: "headings" }, sent: { ...DEFAULTS.sent, count: 5 } } });
    await waitFor(() => expect(screen.getByRole("link", { name: "Open Build" })).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Take this pipeline" })).toBeNull(); // not a second time by mistake
  });

  it("says what the server says when it does not take it, and lets one try again", async () => {
    signIn();
    answer = () => json({ code: "too_many_pipelines", message: "An account can have up to 5 pipelines. Delete one first, or change one that you have." }, 409);
    open(link);
    fireEvent.click(await screen.findByRole("button", { name: "Take this pipeline" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("An account can have up to 5 pipelines.");
    expect(button("Take this pipeline")).toBeEnabled();
  });

  it("follows the address when another link is opened in its place", async () => {
    open(link);
    await screen.findByText("Five passages sent");
    act(() => {
      window.history.replaceState(null, "", `/p${byHand({ sent: { count: 7 } })}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByText("Seven passages sent")).toBeInTheDocument();
  });
});

describe("the page", () => {
  it("is there only on a server that has pipelines", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => noteWhatTheServerSays({ pipelines: false }));
    expect(() => open("")).toThrow("there is no page here");
  });

  it("is open to everyone, is counted, and is for no search engine and in no sitemap", () => {
    expect(kindOf("/p")).toBe("reading");
    expect(countedPage("/p")).toBe("shared");
    expect(metadata.title).toBe("A shared pipeline");
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(sitemap().filter(({ url }) => new URL(url).pathname === "/p")).toEqual([]);
  });
});
