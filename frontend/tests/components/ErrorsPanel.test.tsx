import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsPanel } from "@/components/dashboard/MetricsPanel";
import type { SiteError, SiteErrors } from "@/lib/api/types";
import { json, standInForFetch, type Sent } from "../unit/studyServer";

const who = vi.hoisted(() => ({ is_admin: true }));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ user: who }) }));

const LAST = Date.UTC(2026, 11, 26, 14, 3) / 1000;
const ID = "0f8fad5b-d9cd-469f-a165-70867728950e";
const line = (patch: Partial<SiteError> = {}): SiteError => ({
  kind: "OperationalError", said: "The database could not be reached, or gave up on what it was asked.", place: "src.db.session:243",
  times: 12, days: 1, first_at: LAST - 60, last_at: LAST, route: "/api/v1/documents/{doc_id}", method: "GET", status: 500,
  request_id: ID, version: "0123456789ab", ...patch,
});

let sent: Sent[];
let answer: () => Response | SiteErrors;
beforeEach(() => {
  who.is_admin = true;
  window.history.replaceState(null, "", "/dashboard?tab=errors");
  answer = () => ({ days: 30, mails: false, errors: [] });
  sent = standInForFetch(({ path }) => (path === "/api/v1/dashboard/errors" ? answer() : json({ uptime_s: 60 })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/** What a line says of itself, by the name of each fact. */
const facts = (row: HTMLElement) => Object.fromEntries(
  within(row).getAllByRole("term").map((term) => [term.textContent!, term.nextElementSibling!.textContent!]),
);

describe("the Errors tab", () => {
  it("is open where the mail leads, and asks for nothing but what failed", async () => {
    render(<MetricsPanel />);
    expect(await screen.findByText("Nothing failed in the last 30 days.")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Errors", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Errors" })).toBeInTheDocument();
    expect(sent.map(({ path }) => path)).toEqual(["/api/v1/dashboard/errors"]);
    expect(screen.queryByRole("list", { name: "What failed" })).toBeNull();
  });

  it("is not there for a member, who asks for nothing", () => {
    who.is_admin = false;
    render(<MetricsPanel />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("says what failed, where, how often, when last, and what to look for in the log", async () => {
    answer = () => ({ days: 30, mails: false, errors: [line({ days: 3, first_at: LAST - 5 * 86_400 }), line({ kind: "ZeroDivisionError", said: null, times: 1 })] });
    render(<MetricsPanel />);
    const [known, unknown] = within(await screen.findByRole("list", { name: "What failed" })).getAllByRole("listitem");
    expect(known).toHaveTextContent(/^The database could not be reached, or gave up on what it was asked\./);
    expect(facts(known)).toEqual({
      Last: expect.stringMatching(/26.*, for the first time on .*21/), Kind: "OperationalError", Where: "src.db.session:243",
      "Asked for": "GET /api/v1/documents/{doc_id}, answered with 500", Reference: ID, Version: "0123456789ab",
    });
    expect(known.children[1]).toHaveTextContent(/^12 timeson 3 days$/);
    // Nobody has said yet what that one means: its class stands in place of it, once.
    expect(unknown.firstElementChild).toHaveTextContent(/^ZeroDivisionError$/);
    expect(facts(unknown)).not.toHaveProperty("Kind");
    expect(unknown.children[1]).toHaveTextContent(/^1 time$/);
  });

  it("says of a page, a job and an answer that broke off only what there is to say", async () => {
    const none = { method: null, status: null, request_id: null, version: null };
    answer = () => ({ days: 30, mails: true, errors: [
      line({ kind: "page_failed", said: "A page of the site stopped working in a browser.", place: "/files/[id] TypeError", route: "/files/[id]", ...none }),
      line({ kind: "KeyError", said: null, route: "job index_build", ...none }),
      line({ kind: "chat_model_slow", said: "The provider of the chat model took too long to answer.", route: "/api/v1/ask", method: "POST", status: null }),
    ] });
    render(<MetricsPanel />);
    const [page, job, stream] = within(await screen.findByRole("list", { name: "What failed" })).getAllByRole("listitem");
    expect(Object.keys(facts(page))).toEqual(["Last", "Kind", "Where"]);
    expect(facts(job)).toMatchObject({ In: "job index_build" });
    expect(facts(stream)["Asked for"]).toBe("POST /api/v1/ask");
  });

  it.each([
    [true, "The first of a kind on a day is also sent by email to whoever runs the site."],
    [false, "No email is sent about it. Whoever runs the server can turn that on with the setting RAG_ALERTS__TO."],
  ])("says whether somebody is told by mail (%s)", async (mails, said) => {
    answer = () => ({ days: 30, mails, errors: [] });
    render(<MetricsPanel />);
    expect(await screen.findByText(/^This counts requests that the server answered with an error/)).toHaveTextContent(said);
  });

  it("says so when it cannot be loaded, and asks again", async () => {
    answer = () => json({ code: "service_unavailable", message: "Not now.", request_id: "r" }, 503);
    render(<MetricsPanel />);
    expect(await screen.findByText("What failed could not be loaded")).toBeInTheDocument();
    answer = () => ({ days: 30, mails: false, errors: [] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Nothing failed in the last 30 days.")).toBeInTheDocument();
  });
});
