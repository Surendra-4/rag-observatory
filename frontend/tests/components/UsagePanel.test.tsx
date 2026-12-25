import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsPanel } from "@/components/dashboard/MetricsPanel";
import type { UsageReport } from "@/lib/api/types";
import { PUBLIC_PAGES } from "@/lib/usage";
import { COUNTED } from "@/lib/usageWords";
import { held, json, standInForFetch, type Sent } from "../unit/studyServer";

const who = vi.hoisted(() => ({ is_admin: true }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who }) }));

/** The last days before Christmas, with these counts at their end and nothing that may be told before. */
function report(length: number, patch: Partial<UsageReport> = {}): UsageReport {
  const days = Array.from({ length }, (_, i) => new Date(Date.UTC(2026, 11, 24 - (length - 1 - i))).toISOString().slice(0, 10));
  const late = <T,>(none: T, ...counts: (number | null)[]) => [...Array(length - counts.length).fill(none), ...counts];
  const counts: Record<string, (number | null)[]> = { asked: [9, 14, null], page_read: [40, 61, 22], index_built: [null, 4, null] };
  return {
    on: true, days, active: late(null, 4, 6, null),
    features: Object.keys(COUNTED).map((name) => ({ name, counts: late(null, ...(counts[name] ?? [null])) })),
    path: { signed_up: 8, added_a_file: 7, asked: 5, built_an_index: null },
    public: PUBLIC_PAGES.map((page) => ({ page, counts: late(0, ...(page === "home" ? [12, 0, 31] : [0])) as number[] })),
    not_counted: null, ...patch,
  };
}

let sent: Sent[];
let answer: (days: number) => object | Promise<object>;
beforeEach(() => {
  who.is_admin = true;
  window.history.replaceState(null, "", "/dashboard?tab=usage");
  answer = (days) => report(days);
  sent = standInForFetch(({ path, query }) => (path === "/api/v1/dashboard/usage" ? answer(Number(query.get("days"))) : json({ uptime_s: 60 })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const open = async () => {
  render(<MetricsPanel />);
  await screen.findByRole("heading", { name: "Accounts active each day" });
};
const block = (name: string) => within(screen.getByRole("heading", { level: 3, name }).parentElement!);
const rows = (name: string) => block(name).getAllByRole("listitem").map((row) => row.textContent);
const chart = () => screen.getByRole("group", { name: /^Accounts active each day\./ });

describe("the Usage tab", () => {
  it("says what it is and that it never shows one person, and does not ask for the live counts of the server", async () => {
    await open();
    expect(screen.getByText(/^What all accounts but the admin’s did here, added up, for days that are over\. A number with fewer than 3 accounts behind it is not given\.$/)).toBeInTheDocument();
    expect(screen.getByText("Counted day by day, in the site’s own database.")).toBeInTheDocument();
    expect(sent.map(({ path, query }) => `${path}?${query}`)).toEqual(["/api/v1/dashboard/usage?days=30"]);
  });

  it("is not there for a member, who asks for nothing", () => {
    who.is_admin = false;
    render(<MetricsPanel />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("draws the accounts of each day, and says of a day with fewer than 3 only that", async () => {
    await open();
    const days = within(chart()).getAllByRole("button");
    expect(days).toHaveLength(30);
    expect(days.slice(-3).map((day) => day.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/22.*: 4 accounts\.$/), expect.stringMatching(/23.*: 6 accounts\.$/), expect.stringMatching(/24.*: fewer than 3 accounts\.$/),
    ]);
    expect(screen.getByText(/^The most on one day: 6 accounts, on /)).toBeInTheDocument();
    expect(screen.getByText("A day with fewer than 3 accounts")).toBeInTheDocument();
    const last = days.at(-1)!;
    act(() => last.focus());
    expect(screen.getByText(last.getAttribute("aria-label")!)).toBeInTheDocument();
    fireEvent.keyDown(last, { key: "ArrowLeft" });
    expect(days.at(-2)).toHaveFocus();
  });

  it("puts what was done in order, by what may be told, and names the rest", async () => {
    await open();
    expect(rows("What was done").map((row) => row!.replace(/, most on.*/, ""))).toEqual(["Pages opened123", "Questions asked23", "Indexes built4"]);
    expect(block("What was done").getByText(/^Done by fewer than 3 accounts on each of these days, if at all: sign-ins, files added, .* and settings changed\.$/)).toBeInTheDocument();
  });

  it("shows how many accounts took each step, in the order of the steps", async () => {
    await open();
    expect(rows("From signing up to building an index")).toEqual([
      "Signed upAccounts: 8", "Added a fileAccounts: 7", "Asked a questionAccounts: 5", "Built an indexFewer than 3 accounts",
    ]);
    expect(block("From signing up to building an index").getByText("The accounts made in this time, and how many of those have done each of the others at least once.")).toBeInTheDocument();
  });

  it("draws the rows of a block on one scale, so that a page read ten times is not as tall as one read a thousand times", async () => {
    answer = (days) => report(days, { public: PUBLIC_PAGES.map((page) => ({ page, counts: Array(days).fill(page === "home" ? 1000 : page === "privacy" ? 10 : 0) })) });
    await open();
    const tallest = (page: string) => {
      const row = block("Pages opened by visitors who are not signed in").getByText(page).closest("li")!;
      return row.querySelector<HTMLElement>("[style*=height]")!.style.height;
    };
    expect([tallest("Home"), tallest("Privacy")]).toEqual(["100%", "1%"]);
  });

  it("counts the visits to the public pages, none included", async () => {
    await open();
    expect(rows("Pages opened by visitors who are not signed in").map((row) => row!.replace(/, most on.*/, ""))).toEqual(["Home43", "How it works0", "Findings0", "Posts of Findings0", "Privacy0"]);
  });

  it.each([
    [null, "Fewer than 3 accounts have turned counting off. What those do is in none of these numbers."],
    [5, "5 accounts have turned counting off. What those do is in none of these numbers."],
  ])("says how many are not in it (%s)", async (not_counted, said) => {
    answer = (days) => report(days, { not_counted });
    await open();
    expect(screen.getByText(said)).toBeInTheDocument();
  });

  it("has every number of every day in tables, the latest first", async () => {
    await open();
    const table = screen.getByRole("table", { name: "What accounts did each day", hidden: true });
    const [head, today, yesterday] = within(table).getAllByRole("row", { hidden: true });
    expect(head.children).toHaveLength(2 + Object.keys(COUNTED).length);
    expect(today.children[1]).toHaveTextContent("<3fewer than 3 accounts");
    expect([...yesterday.children].slice(1, 5).map((cell) => cell.textContent)).toEqual(["6", "61", "14", "4"]);
  });

  it("asks for another period, and keeps what it has until that comes", async () => {
    await open();
    const later = held<object>();
    answer = () => later.promise;
    fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
    await waitFor(() => expect(sent.at(-1)!.query.get("days")).toBe("7"));
    expect(within(chart()).getAllByRole("button")).toHaveLength(30);
    await act(async () => later.give(report(7)));
    expect(within(chart()).getAllByRole("button")).toHaveLength(7);
  });

  it("says so when nothing can be told of any day", async () => {
    answer = (days) => report(days, { active: Array(days).fill(null), features: Object.keys(COUNTED).map((name) => ({ name, counts: Array(days).fill(null) })) });
    await open();
    expect(screen.getByText("On each of these days fewer than 3 accounts used the site.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /^Accounts active/ })).toBeNull();
    expect(block("What was done").queryAllByRole("listitem")).toEqual([]);
  });

  it("says when counting is off on this server, and offers no period", async () => {
    answer = (days) => report(days, { on: false });
    render(<MetricsPanel />);
    expect(await screen.findByText("Counting is off on this server")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("says why it could not be loaded, and asks again", async () => {
    answer = () => json({ code: "service_unavailable", message: "The server is starting." }, 503);
    render(<MetricsPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The server is starting.");
    answer = (days) => report(days);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Accounts active each day" })).toBeInTheDocument();
  });
});
