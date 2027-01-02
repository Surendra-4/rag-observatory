import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminRoom } from "@/components/admin/AdminRoom";
import { dateOf, exact } from "@/components/admin/words";
import type { AdminAccount } from "@/lib/api/types";
import { account, ACCOUNTS, accountsOf, ME, overviewOf } from "../setup/adminAnswers";
import { standInForFetch, type Sent } from "../unit/studyServer";
import { newsletterOf } from "../setup/newsletterAnswers";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ status: "authenticated", ready: true, user: { id: "u-admin", is_admin: true } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin", useRouter: () => ({ replace: () => {}, push: () => {} }) }));

let sent: Sent[];
/** What the server's list holds: the rows of the page asked for, how many the search leaves, and how many there are. */
let list: (query: URLSearchParams) => { rows: AdminAccount[]; matching: number; total: number };
let broken: boolean;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-29T03:41:00Z") });
  list = () => ({ rows: ACCOUNTS, matching: 3, total: 3 });
  broken = false;
  sent = standInForFetch(({ path, query }) => {
    if (broken) return new Response(JSON.stringify({ message: "Broken." }), { status: 500 });
    if (path.endsWith("/overview")) return overviewOf(Number(query.get("days")));
    if (path.endsWith("/newsletter")) return newsletterOf();
    const { rows, matching, total } = list(query);
    return accountsOf(query, rows, matching, total);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async () => { render(<AdminRoom me={ME} />); await pass(0); };
const press = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); await pass(0); };
const type = (text: string) => act(async () => { fireEvent.change(screen.getByLabelText("Find by name or address"), { target: { value: text } }); });
const listAsked = () => sent.filter(({ path }) => path.endsWith("/accounts")).map(({ query, find }): Record<string, string | undefined> => ({ ...Object.fromEntries(query), find }));
const latest = () => listAsked().at(-1)!;
const table = () => screen.getByRole("table", { name: "Everyone with an account" });
const rows = () => within(table()).getAllByRole("row").slice(1);
const cells = (row: HTMLElement) => [...row.querySelectorAll("td")].map((cell) => cell.textContent);
const sortBy = (name: string) => press(within(table()).getByRole("button", { name }));

describe("the accounts table", () => {
  it("has a row for each account, marks the admin’s own, and says not counted in place of what such an account did", async () => {
    await open();
    expect(within(table()).getAllByRole("columnheader").map((heading) => heading.textContent)).toEqual(["Name", "Address", "Joined", "Sign-in", "Last active", "Questions", "Searches", "Files"]);
    const [ada, owner, ben] = rows();
    expect(cells(ada)).toEqual(["Ada", "ada@example.com", expect.stringContaining("Dec"), "Google", expect.stringContaining("10 minutes ago"), "5", "3", "2"]);
    expect(cells(owner)[0]).toBe("Owner Personyou");
    expect(cells(ben)).toEqual(["Ben", "ben@example.comNot confirmed", expect.stringContaining("Dec"), "Password", "not counted"]);
    expect(within(ben).getByText("not counted")).toHaveAttribute("colspan", "4");
    expect(screen.getByText(/“not counted” is an account that has turned counting off/)).toBeInTheDocument();
  });

  it("says when an account was last here as people say it, with the exact time on hover and for a screen reader", async () => {
    list = () => ({
      rows: ["2026-12-29T03:40:30Z", "2026-12-29T03:38:00Z", "2026-12-28T12:00:00Z", "2026-12-20T12:00:00Z", "2026-09-01T12:00:00Z", null].map((last_active, i) => account({ id: `u${i}`, last_active })),
      matching: 6, total: 6,
    });
    await open();
    // What is seen: the words, without the exact time that a screen reader hears after them.
    expect(rows().map((row) => { const cell = row.querySelectorAll("td")[4]; return (cell.querySelector("time")?.firstChild ?? cell).textContent; })).toEqual([
      "just now", "3 minutes ago", "yesterday", "9 days ago", dateOf("2026-09-01T12:00:00Z"), "not known",
    ]);
    const moment = rows()[1].querySelectorAll("time")[1];
    expect(moment).toHaveAttribute("title", exact("2026-12-29T03:38:00Z"));
    expect(moment.querySelector(".sr-only")).toHaveTextContent(exact("2026-12-29T03:38:00Z"));
    expect(moment).toHaveAttribute("dateTime", "2026-12-29T03:38:00Z");
  });

  it("asks the server with the words 300 ms after the last key, from the first page", async () => {
    await open();
    expect(listAsked()).toHaveLength(1);
    await type("ad");
    await pass(200);
    await type("ada");
    await pass(299);
    expect(listAsked()).toHaveLength(1);
    await pass(1);
    expect(listAsked()).toHaveLength(2);
    expect(latest()).toEqual({ offset: "0", limit: "50", sort: "last_active", order: "desc", find: "ada" });
    expect(screen.getByLabelText("Find by name or address")).toHaveAttribute("maxlength", "100");
    expect(screen.getByText(/found, of 3 accounts/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull(); // three fit on one page
  });

  it("sends the words as they are typed, marks included", async () => {
    await open();
    await type("a&b=100%_ +#");
    await pass(300);
    expect(latest().find).toBe("a&b=100%_ +#");
  });

  it("never puts what is looked for into the address, which a host notes in its log", async () => {
    await open();
    expect(latest().find).toBeUndefined();
    await type("Ünal@example.com");
    await pass(300);
    const asked = sent.filter(({ path }) => path.endsWith("/accounts")).at(-1)!;
    expect(asked.find).toBe("Ünal@example.com");
    expect([...asked.query.keys()].sort()).toEqual(["limit", "offset", "order", "sort"]);
    expect(decodeURIComponent(`${asked.path}?${asked.query}`).toLowerCase()).not.toMatch(/nal|example/);
  });

  it("says that no account matches", async () => {
    await open();
    list = () => ({ rows: [], matching: 0, total: 3 });
    await type("zed");
    await pass(300);
    // In sight, and said to a screen reader, whose keyboard is still in the field.
    expect(screen.getAllByText("No account matches “zed”.").map((said) => said.getAttribute("role"))).toEqual(["status", null]);
    expect(screen.queryByText(/ of 0\b/)).toBeNull();
  });

  it("says to a screen reader how many a search found, and nothing where nothing is looked for", async () => {
    await open();
    expect(screen.queryByText(/ found$/)).toBeNull();
    list = () => ({ rows: [account({ id: "u1" })], matching: 1, total: 3 });
    await type("ada");
    await pass(300);
    expect(screen.getByText("1 account found")).toHaveAttribute("role", "status");
  });

  it("asks the server for another order by a press on a column’s head", async () => {
    await open();
    const order = () => [latest().sort, latest().order];
    await sortBy("Name");
    expect(order()).toEqual(["name", "asc"]);
    await sortBy("Name");
    expect(order()).toEqual(["name", "desc"]);
    await sortBy("Address");
    expect(order()).toEqual(["email", "asc"]);
    await sortBy("Joined"); // dates from the newest
    expect(order()).toEqual(["joined", "desc"]);
    expect(within(table().closest(".table-frame") as HTMLElement).getByRole("status")).toHaveTextContent("Sorted by Joined, newest first.");
    await sortBy("Last active");
    expect(order()).toEqual(["last_active", "desc"]);
    await sortBy("Last active");
    expect(order()).toEqual(["last_active", "asc"]);
    await sortBy("Questions");
    expect(order()).toEqual(["questions", "desc"]);
    await sortBy("Files");
    expect(order()).toEqual(["files", "desc"]);
    expect(within(table()).getByRole("columnheader", { name: "Files" })).toHaveAttribute("aria-sort", "descending");
    expect(within(table()).queryByRole("button", { name: "Searches" })).toBeNull(); // the server cannot sort by it
    expect(within(table()).queryByRole("button", { name: "Sign-in" })).toBeNull();
  });

  it("shows fifty at a time, and says which of how many", async () => {
    const all = Array.from({ length: 312 }, (_, i) => account({ id: `u${i}`, name: `Person ${i + 1}`, email: `person${i + 1}@example.com` }));
    list = (query) => ({ rows: all.slice(Number(query.get("offset")), Number(query.get("offset")) + 50), matching: 312, total: 312 });
    await open();
    expect(screen.getByText(/^1 to 50 of 312$/)).toBeInTheDocument();
    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    expect(previous).toBeDisabled();
    await press(next);
    expect(latest().offset).toBe("50");
    expect(screen.getByText(/^51 to 100 of 312$/)).toBeInTheDocument();
    await press(previous);
    expect(latest().offset).toBe("0");
    for (let i = 0; i < 6; i++) await press(next);
    expect(screen.getByText(/^301 to 312 of 312$/)).toBeInTheDocument();
    expect(next).toBeDisabled();
    await sortBy("Name"); // another order begins at the start
    expect(latest().offset).toBe("0");
  });

  it("goes to the last page there is when the one that is open has gone", async () => {
    let count = 120;
    list = (query) => ({ rows: Number(query.get("offset")) < count ? [account({ id: `at${query.get("offset")}` })] : [], matching: count, total: count });
    await open();
    await press(screen.getByRole("button", { name: "Next" }));
    await press(screen.getByRole("button", { name: "Next" }));
    expect(latest().offset).toBe("100");
    count = 60;
    await pass(30_000);
    await pass(0);
    expect(latest().offset).toBe("50");
  });

  it("renews the page that is open, with the words and the order it has", async () => {
    await open();
    await sortBy("Name");
    await type("ada");
    await pass(300);
    const before = listAsked().length;
    await pass(30_000);
    expect(listAsked()).toHaveLength(before + 1);
    expect(latest()).toEqual({ offset: "0", limit: "50", sort: "name", order: "asc", find: "ada" });
  });

  it("keeps the rows that came when a renewing fails, and says so", async () => {
    await open();
    broken = true;
    await pass(30_000);
    expect(rows()).toHaveLength(3);
    expect(screen.getByText(/The list did not renew, and the page keeps trying\./)).toBeInTheDocument();
    expect(screen.getByText(/The latest try got nothing\. The page keeps trying by itself\./)).toBeInTheDocument();
  });

  it("counts on its own how old the numbers are", async () => {
    await open();
    const age = () => screen.getByText(/^From \d\d:/).textContent!.replace(/^From [\d:]+, /, "");
    expect(age()).toBe("just now.");
    await pass(12_000);
    expect(age()).toBe("12 seconds ago.");
    broken = true;
    await pass(60_000); // the numbers that came stay, and so does their age
    expect(age()).toBe("1 minute ago.");
  });
});

describe("before the first answer", () => {
  it("waits, and then says calmly what went wrong and that it keeps trying", async () => {
    broken = true;
    render(<AdminRoom me={ME} />);
    expect(screen.getByText("Loading the numbers")).toBeInTheDocument();
    expect(screen.getByText("Loading the accounts")).toBeInTheDocument();
    await pass(0);
    expect(screen.getByText("The numbers have not come yet")).toBeInTheDocument();
    expect(screen.getByText("The accounts have not come yet")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    broken = false;
    await pass(30_000);
    await pass(0);
    expect(table()).toBeInTheDocument();
  });
});
