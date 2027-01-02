import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Admin, { metadata } from "@/app/admin/page";
import sitemap from "@/app/sitemap";
import { AdminPage } from "@/components/admin/AdminPage";
import { Freshness } from "@/components/admin/Freshness";
import { clock } from "@/components/admin/words";
import { dayName } from "@/components/dashboard/DayColumns";
import { AppFrame } from "@/components/layout/AppFrame";
import { noteSignIn } from "@/lib/auth/beenHere";
import { kindOf } from "@/components/layout/rooms";
import { countedPage } from "@/components/layout/useCountedPages";
import { documentsApi, statusApi, type AuthUser } from "@/lib/api";
import { pageAt } from "@/lib/pageErrors";
import { accountsOf, AS_OF, emptyOverview, ME, overviewOf, unknownOverview } from "../setup/adminAnswers";
import { newsletterOf } from "../setup/newsletterAnswers";
import { expectAccessible } from "../setup/accessible";
import { standInForFetch, type Sent } from "../unit/studyServer";
import type { AdminOverview } from "@/lib/api/types";
import { ToastProvider } from "@/components/ui/Toast";

const now = vi.hoisted(() => ({ user: null as AuthUser | null, status: "authenticated", ready: true, replace: vi.fn() }));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: now.status, ready: now.ready, user: now.user, noAnswer: null, accountDeleted: false, stillOpen: null, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin", useRouter: () => ({ replace: now.replace, push: () => {} }) }));
const usage = vi.hoisted(() => ({ counting: vi.fn(), count: vi.fn() }));
vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), ...usage }));

const ADMIN: AuthUser = { id: ME, email: "owner@example.com", name: "Owner", provider: "github", email_verified: true, is_admin: true, created_at: "2026-12-01T00:00:00+00:00" };
const MEMBER: AuthUser = { ...ADMIN, id: "u-ada", email: "ada@example.com", name: "Ada", is_admin: false };
const ofAdmin = (sent: Sent[]) => sent.filter(({ path }) => path.startsWith("/api/v1/admin/"));

let sent: Sent[];
let answer: { overview: (days: number) => AdminOverview; status: number };

beforeEach(() => {
  Object.assign(now, { user: ADMIN, status: "authenticated", ready: true });
  now.replace.mockReset();
  usage.counting.mockReset().mockResolvedValue({ server: true, here: false });
  usage.count.mockReset();
  answer = { overview: overviewOf, status: 200 };
  window.localStorage.clear();
  document.title = "";
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  sent = standInForFetch(({ path, query }) => {
    if (answer.status !== 200) return new Response(JSON.stringify({ message: "No." }), { status: answer.status });
    if (path.endsWith("/newsletter")) return newsletterOf();
    return path.endsWith("/overview") ? answer.overview(Number(query.get("days"))) : accountsOf(query);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const missing = () => screen.queryByRole("heading", { level: 1, name: "There is no page here" });
const admin = () => screen.queryByRole("heading", { level: 1, name: "Admin" });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });

describe("who may see the admin page", () => {
  it("is nobody who is not signed in: they are sent to sign in, and back here afterwards, and nothing is asked", async () => {
    Object.assign(now, { user: null, status: "anonymous" });
    noteSignIn(); // on this browser before: someone who never has is led to make an account (FirstSteps.test.tsx)
    render(<AppFrame><Admin /></AppFrame>);
    await settle();
    expect(kindOf("/admin")).toBe("account");
    expect(now.replace.mock.calls).toEqual([["/login?next=%2Fadmin"]]);
    expect(admin()).toBeNull();
    expect(ofAdmin(sent)).toEqual([]);
  });

  it("is not a member: they see what an address without a page shows, and the server is not asked at all", async () => {
    now.user = MEMBER;
    render(<AdminPage />);
    await settle();
    expect(missing()).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Places to go" })).toBeInTheDocument();
    expect(admin()).toBeNull();
    await waitFor(() => expect(document.title).toBe("Page not found · The RAG Observatory"));
    expect(sent).toEqual([]);
  });

  it("keeps a member’s view clear of the notes that stand over a room, as an address without a page is", async () => {
    now.user = { ...MEMBER, created_at: "2026-11-01T00:00:00Z" };
    usage.counting.mockResolvedValue({ server: true, here: true });
    render(<AppFrame><Admin /></AppFrame>);
    await settle();
    expect(missing()).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(ofAdmin(sent)).toEqual([]);
  });

  it("is never shown before it is known who is signed in: the waiting state, and nothing is asked", async () => {
    Object.assign(now, { user: null, status: "loading", ready: false });
    render(<AppFrame><Admin /></AppFrame>);
    await settle();
    expect(screen.getByText("Opening your account")).toBeInTheDocument();
    expect(admin()).toBeNull();
    expect(missing()).toBeNull();
    expect(sent).toEqual([]);
  });

  it("asks its three routes for the admin, with their own sign-in and nothing else", async () => {
    render(<AdminPage />);
    await waitFor(() => expect(admin()).toBeInTheDocument());
    await waitFor(() => expect(ofAdmin(sent)).toHaveLength(3));
    const [overview, accounts, mails] = ["/overview", "/accounts", "/newsletter"].map((end) => ofAdmin(sent).find(({ path }) => path.endsWith(end))!);
    expect([mails.path, mails.method, mails.query.toString()]).toEqual(["/api/v1/admin/newsletter", "GET", ""]);
    expect([overview.path, overview.query.toString()]).toEqual(["/api/v1/admin/overview", "days=30"]);
    expect([accounts.path, Object.fromEntries(accounts.query), accounts.find]).toEqual(["/api/v1/admin/accounts", { offset: "0", limit: "50", sort: "last_active", order: "desc" }, undefined]);
    await waitFor(() => expect(document.title).toBe("Admin · The RAG Observatory"));
  });

  it("tells an admin whose own address is not confirmed what to do, and asks the server nothing", async () => {
    now.user = { ...ADMIN, email_verified: false };
    render(<AdminPage />);
    await settle();
    expect(admin()).toBeInTheDocument();
    expect(screen.getByText("Confirm your email address first")).toBeInTheDocument();
    expect(screen.getByText(/it opens only for an admin whose own address is confirmed\. Signing in with Google or GitHub confirms it\. So does a new password, set with the link that is mailed for one\./)).toBeInTheDocument();
    expect(missing()).toBeNull();
    expect(ofAdmin(sent)).toEqual([]);
    expect(document.title).toBe("Admin · The RAG Observatory");
  });

  it("tells the admin of a server that asks nobody to sign in that it has no such page, and asks no more", async () => {
    answer.status = 404;
    render(<AdminPage />);
    await waitFor(() => expect(screen.getByText("No admin page on this server")).toBeInTheDocument());
    expect(screen.getByText("This server does not ask people to sign in. The admin page is there only where it does.")).toBeInTheDocument();
    expect(missing()).toBeNull();
    const asked = sent.length;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(sent).toHaveLength(asked);
    expect(screen.queryByText("Accounts in all")).toBeNull();
  });

  it.each([401, 403])("shows what an address without a page shows once the server answers %d, and asks no more", async (status) => {
    answer.status = status;
    render(<AdminPage />);
    await waitFor(() => expect(missing()).toBeInTheDocument());
    const asked = sent.length;
    expect(asked).toBeLessThanOrEqual(3); // the numbers, the accounts and the mails, at once
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(sent).toHaveLength(asked);
    expect(admin()).toBeNull();
  });
});

describe("the page to a search engine and to the counting of use", () => {
  it("is a room: not to be listed, not in the sitemap, not counted, and known by its pattern when it breaks", () => {
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.title).toEqual({ absolute: "" }); // the page names the tab itself, so that a member is told of no page
    expect(sitemap().filter(({ url }) => url.includes("/admin"))).toEqual([]);
    expect(countedPage("/admin")).toBeNull();
    expect(pageAt("/admin")).toBe("/admin");
  });
});

/** The part of the page under a heading of that name. */
const region = (name: string) => within(screen.getByRole("region", { name }));
/** The tile of that name, with its number and what it says under it. */
const tile = (name: string) => screen.getByText(name, { selector: "p" }).parentElement!.textContent;

async function open() {
  const view = render(<AdminPage />);
  await waitFor(() => expect(screen.getByText("Accounts in all", { selector: "p" })).toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("table", { name: "Everyone with an account" })).toBeInTheDocument());
  return view;
}

describe("every part of the page, from an answer with some life in it", () => {
  it("says when the numbers are from, and the choice of the period", async () => {
    await open();
    expect(screen.getByText(/^From \d\d:/)).toHaveTextContent(`From ${clock(AS_OF)}, just now.`);
    expect(screen.getByText("New numbers every 30 seconds.", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Renew now" })).toBeInTheDocument();
    expect(within(screen.getByRole("radiogroup", { name: "Period" })).getByRole("radio", { checked: true })).toHaveAccessibleName("30 days");
  });

  it("tells a screen reader that the numbers are up to date, once it was asked to renew them", async () => {
    render(<ToastProvider><AdminPage /></ToastProvider>);
    await waitFor(() => expect(screen.getByText("Accounts in all", { selector: "p" })).toBeInTheDocument());
    expect(screen.queryByText("Up to date.")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Renew now" })); });
    expect(await screen.findByText("Up to date.")).toHaveClass("sr-only");
  });

  it("has the tiles of the accounts, the new and the active", async () => {
    await open();
    expect(tile("Accounts in all")).toContain("12");
    expect([tile("New today"), tile("New this week"), tile("New this month")]).toEqual([expect.stringContaining("New today1"), expect.stringContaining("week4"), expect.stringContaining("month6")]);
    expect([tile("Active now"), tile("Active today"), tile("Active this week"), tile("Active this month")].map((text) => text!.match(/\d+/)![0])).toEqual(["2", "3", "7", "10"]);
    expect(screen.getByText(/Confirmed their address/).parentElement).toHaveTextContent("Confirmed their address: 9. With files here: 5. Have asked a question: 6.");
  });

  it("leads from the top to the accounts at the foot", async () => {
    await open();
    const link = screen.getByRole("link", { name: "Everyone with an account, by name and address" });
    expect(link).toHaveAttribute("href", "#accounts");
    expect(document.getElementById("accounts")).toBe(screen.getByRole("region", { name: "Everyone with an account" }));
  });

  it("has each chart with its numbers in words: by day, against the budget, and by the hour in the reader’s own time", async () => {
    await open();
    for (const title of ["New accounts", "Accounts in all", "Active accounts", "Calls to the chat model", "Questions asked", "Searches with passages only", "Files added",
      "Pages opened by members", "Pages read by visitors", "Errors", "By hour of the day"]) {
      expect(region(title).getByRole("figure")).toBeInTheDocument();
    }
    expect(region("New accounts").getByText("3 in these 30 days.")).toBeInTheDocument();
    expect(region("New accounts").getByRole("figure")).toHaveTextContent("The most on one day: 2 new accounts, on");
    // The running total ends on what there is now and goes back by the new ones.
    for (const [day, words] of [["2026-12-29", "12 accounts."], ["2026-12-28", "11 accounts."], ["2026-12-27", "9 accounts."]]) {
      expect(region("Accounts in all").getByRole("button", { name: `${dayName(day)}: ${words}` })).toBeInTheDocument();
    }
    expect(region("Calls to the chat model").getByText(/^Today 7 of 30 calls and 9,000 of 600,000 tokens\./)).toBeInTheDocument();
    expect(region("Calls to the chat model").getByText("Day’s budget: 30")).toBeInTheDocument();
    expect(region("Errors").getByRole("link", { name: "What failed" })).toHaveAttribute("href", "/dashboard?tab=errors");
    expect(region("By hour of the day").getByRole("figure")).toHaveTextContent("The busiest hour:");
    expect(region("By hour of the day").getByRole("button", { name: /: 4 actions\./ })).toBeInTheDocument();
  });

  it("has every number of every day in one table, the latest first", async () => {
    await open();
    const rows = within(screen.getByRole("table", { name: "All the numbers by day", hidden: true })).getAllByRole("row", { hidden: true });
    expect(rows).toHaveLength(31);
    expect([...rows[1].querySelectorAll("td")].map((cell) => cell.textContent).slice(1)).toEqual(["1", "12", "3", "5", "3", "1", "14", "40", "7", "9,000", "0"]);
  });

  it("has the splits as bars with their numbers, pages and features by their names", async () => {
    await open();
    const lines = (title: string) => region(title).getAllByRole("listitem").map((line) => line.textContent);
    expect(lines("How accounts sign in")).toEqual([expect.stringContaining("Email and password"), expect.stringContaining("Google"), expect.stringContaining("GitHub")]);
    expect(lines("Counting")).toEqual([expect.stringMatching(/Counted.*11/), expect.stringMatching(/Turned off.*1/)]);
    expect(lines("Pages members open most")).toEqual([
      "AskOpened: 40by 5 accounts", expect.stringContaining("The page of a file"), expect.stringContaining("made_later"),
    ]);
    expect(lines("Pages visitors read most")).toEqual([expect.stringMatching(/Home.*120/), expect.stringMatching(/Posts of Findings.*30/)]);
    expect(lines("Features used")).toEqual([expect.stringMatching(/Questions asked.*30.*by 6 accounts/), expect.stringMatching(/Steps opened.*8.*by 2 accounts/)]);
  });

  it("says what the site holds", async () => {
    await open();
    const holds = region("What the site holds");
    const facts = Object.fromEntries(holds.getAllByRole("term").map((term) => [term.textContent, term.nextElementSibling!.textContent]));
    expect(facts).toEqual({
      Files: "20", Passages: "900", Conversations: "14", Pipelines: "3", "Test sets": "1", "Test runs": "2", "Size of the database": "33 MB",
    });
  });

  it("is within the rules of accessibility that can be tried here", async () => {
    answer.overview = () => ({ ...overviewOf(7), days: 30 });
    const { container } = await open();
    await expectAccessible(container);
  });
});

describe("a page with nothing in it, and one where nothing is known", () => {
  it("says “Nothing yet” where a chart would be empty, and draws none", async () => {
    answer.overview = emptyOverview;
    await open();
    for (const title of ["New accounts", "Active accounts", "Calls to the chat model", "Questions asked", "Errors", "By hour of the day", "Pages members open most", "Features used"]) {
      expect(region(title).getByText("Nothing yet"), title).toBeInTheDocument();
      expect(region(title).queryByRole("figure"), title).toBeNull();
    }
    expect(region("Accounts in all").getByRole("figure")).toBeInTheDocument(); // there is one
    expect(region("Calls to the chat model").getByText(/No budget of calls is set for a day\./)).toBeInTheDocument();
    expect(screen.getByText("Size of the database").nextElementSibling).toHaveTextContent("not known");
  });

  it("says “not known” for each number that the server could not work out, and never zero", async () => {
    answer.overview = unknownOverview;
    await open();
    for (const name of ["Accounts in all", "New today", "Active now", "Active this month"]) expect(tile(name)).toContain("not known");
    for (const title of ["New accounts", "Accounts in all", "Questions asked", "By hour of the day"]) expect(region(title).getByText("Not known"), title).toBeInTheDocument();
    expect(region("Calls to the chat model").getByText("Calls to the chat model are not counted here.")).toBeInTheDocument();
    expect(region("How accounts sign in").getByText("Not known")).toBeInTheDocument();
    expect(region("Counting").getAllByText("not known")).toHaveLength(2);
    expect(screen.getByText("Test runs").nextElementSibling).toHaveTextContent("not known");
  });

  it("says of a day whose failures are deleted that their number is not known, and what the mark is", async () => {
    answer.overview = (days) => { const all = overviewOf(days); all.by_day[0].errors = null; return all; };
    await open();
    expect(region("Errors").getByText(/A low grey mark is a day whose record has been deleted\./)).toBeInTheDocument();
    expect(region("Errors").getByRole("button", { name: `${dayName("2026-11-30")}: not known.` })).toBeInTheDocument();
  });

  it("draws no line for a budget far above any day, and says so in words", async () => {
    answer.overview = (days) => { const all = overviewOf(days); all.chat!.today.calls_allowed = 5000; return all; };
    await open();
    expect(region("Calls to the chat model").queryByText(/^Day’s budget/)).toBeNull();
    expect(region("Calls to the chat model").getByText(/The day’s budget of calls is far above any day here\./)).toBeInTheDocument();
  });
});

describe("the charts’ columns", () => {
  it("count in whole numbers, and reach the same on charts that are to be compared", async () => {
    await open();
    const ticks = (title: string) => [...region(title).getByRole("group").querySelectorAll(":scope > span > span")].map((tick) => tick.textContent);
    expect(ticks("New accounts")).toEqual(["0", "1", "2"]);
    expect(ticks("Questions asked")).toEqual(ticks("Files added"));
    fireEvent.click(region("New accounts").getByRole("button", { name: `${dayName("2026-12-28")}: 2 new accounts.` }));
    expect(region("New accounts").getByRole("figure")).toHaveTextContent(`${dayName("2026-12-28")}: 2 new accounts.`);
  });
});

describe("the line that says how old the numbers are", () => {
  const line = (paused: boolean, failed: boolean) => {
    render(<Freshness numbers={null} failed={failed} paused={paused} days={30} onDays={() => {}} renewing={false} onRenew={() => {}} />);
    return screen.getByRole("status").textContent;
  };

  it("says that the page paused where nobody touched it for 10 minutes, whatever the latest try got", () => {
    expect(line(true, false)).toBe(" Paused: nothing here was touched for 10 minutes. New numbers come as soon as you are back.");
    cleanup();
    expect(line(true, true)).toBe(" Paused: nothing here was touched for 10 minutes. New numbers come as soon as you are back.");
    cleanup();
    expect(line(false, true)).toBe(" The latest try got nothing. The page keeps trying by itself.");
    cleanup();
    expect(line(false, false)).toBe(" New numbers every 30 seconds.");
  });
});
