import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewFindings } from "@/components/admin/NewFindings";
import { ToastProvider } from "@/components/ui/Toast";
import { expectAccessible } from "../setup/accessible";
import { MailServer, issue } from "../setup/newsletterAnswers";
import { held, standInForFetch, type Sent } from "../unit/studyServer";

vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => ({ status: "authenticated", ready: true, user: { id: "u", email: "owner@example.com" } }) }));

const TITLE = "What chunk size should you choose?";

let sent: Sent[];
let server: MailServer;
/** A batch waits for this before the server answers it, where a test wants to act in between. */
let wait: ReturnType<typeof held<void>> | null;
let shown: DocumentVisibilityState;

beforeEach(() => {
  vi.useFakeTimers();
  server = new MailServer([
    issue(),
    issue({ slug: "rank-fusion", title: "Is rank fusion useful?", state: "sent", total: 10, sent: 8, failed: 2, date: "2026-12-23" }),
    issue({ slug: "how-small", title: "How small can a vector get?", state: "sending", total: 8, waiting: 3, sent: 4, not_known: 1, date: "2026-12-22" }),
  ]);
  wait = null;
  shown = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => shown });
  sent = standInForFetch(async (one) => {
    if (one.path.endsWith("/next") && wait) await wait.promise;
    return server.answer(one);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async () => { const view = render(<ToastProvider><NewFindings /></ToastProvider>); await pass(); return view; };
const press = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); await pass(); };
const table = () => screen.getByRole("table", { name: "The findings and their mails" });
const row = (title: string) => within(within(table()).getByRole("link", { name: title }).closest("tr")!);
const cells = (title: string) => row(title).getAllByRole("cell").slice(1).map((cell) => cell.textContent);
const posts = () => sent.filter(({ method }) => method === "POST").map(({ path }) => path.replace("/api/v1/admin/newsletter/", ""));
const gets = () => sent.filter(({ method }) => method === "GET");
const send = async (title: string, n: string) => {
  await press(row(title).getByRole("button", { name: `Send to ${n}` }));
  await press(row(title).getByRole("button", { name: `Yes, send it to ${n}` }));
};
const stat = (label: string) => screen.getByText(label).nextElementSibling!.textContent;
const HINT = "Leave empty to use your account’s address. Nothing is kept of another one.";
const OTHER = "sam.reader@example.com";
const field = () => screen.getByLabelText("Send tests to") as HTMLInputElement;
const write = (address: string) => act(() => { fireEvent.change(field(), { target: { value: address } }); });
const testButtons = () => within(table()).getAllByRole("button", { name: /^Send a test/ }).map((button) => button.textContent);
const requests = () => sent.filter(({ method }) => method === "POST").map(({ query, body }) => [query.toString(), body]);

describe("the part of the admin page about the mails", () => {
  it("shows the numbers and every finding with its state, and no address", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 2, name: "New findings by mail" })).toBeInTheDocument();
    expect([stat("Asked and confirmed"), stat("Not confirmed yet"), stat("Stopped")]).toEqual(["12", "3", "1"]);
    expect(screen.getByText("Sent today: 4 of 50")).toBeInTheDocument();
    expect(within(table()).getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["Finding", "Date", "State", "Sent", "Failed", "Not known"]);
    const date = (day: string) => expect.stringMatching(new RegExp(`${day}.*2026|2026.*${day}`));
    expect(cells(TITLE)).toEqual([date("24"), "Not sent", "none yet", "none yet", "none yet"]);
    expect(cells("Is rank fusion useful?")).toEqual([date("23"), "Sent", "8 of 10", "2", "0"]);
    expect(cells("How small can a vector get?")).toEqual([date("22"), "Part sent", "4 of 8", "0", "1"]);
    expect(screen.getByText(/^Not known: the server stopped in the middle of sending/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("@");
    expect(gets().map(({ path }) => path)).toEqual(["/api/v1/admin/newsletter"]);
  });

  it("is left out where the server mails no findings", async () => {
    server.breaks = { what: "", status: 404, message: "Not found." };
    await open();
    expect(screen.queryByRole("heading", { name: "New findings by mail" })).toBeNull();
  });

  it("says why where the numbers did not come, and asks again on request", async () => {
    server.breaks = { what: "", status: 500, message: "Something went wrong on the server." };
    await open();
    expect(screen.getByText("The mails have not come yet")).toBeInTheDocument();
    expect(screen.getByText("Something went wrong on the server.")).toBeInTheDocument();
    await press(screen.getByRole("button", { name: "Try again" }));
    expect(table()).toBeInTheDocument();
  });

  it("mails a test to the admin, says where it went, and renews the day’s count", async () => {
    await open();
    await press(row(TITLE).getByRole("button", { name: "Send a test to myself" }));
    expect(posts()).toEqual(["chunk-size/test"]);
    expect(screen.getByText("Test sent to owner@example.com")).toBeInTheDocument();
    expect(screen.getByText("Sent today: 5 of 50")).toBeInTheDocument();
    expect(gets()).toHaveLength(2);
  });

  it("says under the finding why a test was not sent, in the server’s words", async () => {
    server.breaks = { what: "test", status: 503, message: "The mail server refused it." };
    await open();
    await press(row(TITLE).getByRole("button", { name: "Send a test to myself" }));
    expect(row(TITLE).getByText("The mail server refused it.")).toBeInTheDocument();
  });

  it("sends nothing at the first press: the second says to how many, and Cancel and Escape lead out", async () => {
    await open();
    await press(row(TITLE).getByRole("button", { name: "Send to 12 people" }));
    expect(posts()).toEqual([]);
    expect(row(TITLE).getByRole("button", { name: "Cancel" })).toHaveFocus();
    // The focus comes to "Cancel" first, which says what is asked and of which finding.
    expect(row(TITLE).getByRole("button", { name: "Cancel" })).toHaveAccessibleDescription(`Yes, send it to 12 people ${TITLE}`);
    expect(row(TITLE).getByRole("group", { name: TITLE })).toBeInTheDocument();
    await press(row(TITLE).getByRole("button", { name: "Cancel" }));
    expect(row(TITLE).getByRole("button", { name: "Send to 12 people" })).toHaveFocus();
    await press(row(TITLE).getByRole("button", { name: "Send to 12 people" }));
    await act(async () => { fireEvent.keyDown(row(TITLE).getByRole("button", { name: "Cancel" }), { key: "Escape" }); });
    expect(row(TITLE).queryByRole("button", { name: /^Yes/ })).toBeNull();
    await press(row(TITLE).getByRole("button", { name: "Send to 12 people" }));
    await act(async () => { fireEvent.click(row(TITLE).getByRole("button", { name: "Yes, send it to 12 people" }), { detail: 2 }); });
    await pass();
    expect(posts()).toEqual([]); // the second half of a double click
  });

  it("starts the mail and asks for one batch after another until all are sent, saying how far it is", async () => {
    wait = held<void>();
    await open();
    await send(TITLE, "12 people");
    expect(posts()).toEqual(["chunk-size/start", "chunk-size/next"]);
    expect(row(TITLE).getByText("Sent 0 of 12")).toBeInTheDocument();
    expect(row(TITLE).getByRole("progressbar", { name: `Sending ${TITLE}` })).toHaveAttribute("aria-valuenow", "0");
    expect(cells(TITLE)[1]).toBe("Sending");
    expect(row(TITLE).getByRole("progressbar").closest("[tabindex]")).toHaveFocus(); // the pressed button is gone: the focus stays in the row
    // Nothing else is started meanwhile.
    expect(row("How small can a vector get?").getByRole("button", { name: "Send to 3 people" })).toBeDisabled();
    const release = wait;
    wait = null;
    await act(async () => { release.give(); });
    await pass();
    expect(posts()).toEqual(["chunk-size/start", "chunk-size/next", "chunk-size/next", "chunk-size/next"]);
    expect(cells(TITLE).slice(1, 3)).toEqual(["Sent", "12 of 12"]);
    expect(row(TITLE).queryByRole("button", { name: /^Send to/ })).toBeNull();
    expect(screen.getByText("Sent today: 16 of 50")).toBeInTheDocument();
    expect(gets()).toHaveLength(2); // on arrival, and after the action
  });

  it("stops when the day’s mails are used up, and says how many wait for tomorrow", async () => {
    server.allowed = 11;
    await open();
    await send(TITLE, "12 people");
    expect(posts()).toEqual(["chunk-size/start", "chunk-size/next", "chunk-size/next"]);
    expect(row(TITLE).getByText("The day’s mails are used up. Come back tomorrow: 5 are still waiting.")).toBeInTheDocument();
    expect(cells(TITLE).slice(1, 3)).toEqual(["Part sent", "7 of 12"]);
    expect(row(TITLE).getByRole("button", { name: "Send to 5 people" })).toBeEnabled();
  });

  it("sends the rest of a mail that was left, without starting it again", async () => {
    await open();
    await send("How small can a vector get?", "3 people");
    expect(posts()).toEqual(["how-small/next"]);
  });

  it("stops when the tab is hidden, keeps what was sent, and says what waits", async () => {
    wait = held<void>();
    await open();
    await send(TITLE, "12 people");
    shown = "hidden";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    const release = wait;
    wait = null;
    await act(async () => { release.give(); });
    await pass();
    expect(posts()).toEqual(["chunk-size/start", "chunk-size/next"]); // the one on its way, and no more
    expect(row(TITLE).getByText("Sending stopped when the tab was hidden: 7 are still waiting.")).toBeInTheDocument();
    shown = "visible";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await pass();
    expect(posts()).toHaveLength(2); // it goes on only at a press
    await send(TITLE, "7 people");
    expect(cells(TITLE).slice(1, 3)).toEqual(["Sent", "12 of 12"]);
  });

  it("asks for no more once the page is left", async () => {
    wait = held<void>();
    const { unmount } = await open();
    await send(TITLE, "12 people");
    const before = posts();
    unmount();
    const release = wait;
    wait = null;
    await act(async () => { release.give(); });
    await pass();
    expect(posts()).toEqual(before);
  });

  it("keeps what was sent when a batch fails, and says so", async () => {
    await open();
    wait = held<void>();
    await send(TITLE, "12 people");
    server.breaks = { what: "next", status: 500, code: "internal_error", message: "Something went wrong on the server." };
    const release = wait;
    wait = null;
    await act(async () => { release.give(); });
    await pass();
    expect(row(TITLE).getByText("Sending stopped. Something went wrong on the server. What was sent stays sent.")).toBeInTheDocument();
    expect(gets()).toHaveLength(2); // it asks how it stands now
  });

  it("says that nothing was sent where the mail could not be started", async () => {
    server.breaks = { what: "start", status: 500, code: "internal_error", message: "Something went wrong on the server." };
    await open();
    await send(TITLE, "12 people");
    expect(posts()).toEqual(["chunk-size/start"]);
    expect(row(TITLE).getByText("Nothing was sent. Something went wrong on the server.")).toBeInTheDocument();
    expect(row(TITLE).getByRole("button", { name: "Send to 12 people" })).toBeEnabled();
  });

  it("stops where a round changes nothing, so that it does not ask for ever", async () => {
    server.batch = 0;
    await open();
    await send(TITLE, "12 people");
    expect(posts()).toEqual(["chunk-size/start", "chunk-size/next"]);
    expect(row(TITLE).getByText("Sending stopped, because the last round sent nothing: 12 are still waiting.")).toBeInTheDocument();
  });

  it("stops where the mail server takes none of a round, and does not go on failing the rest", async () => {
    server.batch = 2; // as the server ends a batch after two failures
    server.refuses = 12;
    await open();
    await send(TITLE, "12 people");
    expect(posts()).toEqual(["chunk-size/start", "chunk-size/next"]);
    expect(row(TITLE).getByText("Sending stopped, because the last round sent nothing: 10 are still waiting.")).toBeInTheDocument();
  });

  it("puts the failed ones back and sends them on request", async () => {
    await open();
    await press(row("Is rank fusion useful?").getByRole("button", { name: "Try the 2 that failed again" }));
    expect(posts()).toEqual(["rank-fusion/again", "rank-fusion/next"]);
    expect(cells("Is rank fusion useful?").slice(1, 4)).toEqual(["Sent", "10 of 10", "0"]);
  });

  it("asks on arrival and after each action, and not every half minute", async () => {
    await open();
    await pass(10 * 60_000);
    expect(sent).toHaveLength(1);
  });

  it("has one empty field for another address, above the list, said in the words agreed", async () => {
    await open();
    expect(screen.getAllByRole("textbox")).toEqual([field()]);
    expect(field()).toHaveAttribute("type", "email");
    expect(field()).toHaveAttribute("placeholder", "my own address");
    expect(field()).toHaveAttribute("autocomplete", "off");
    expect(field()).toHaveValue("");
    expect(field()).toHaveAccessibleDescription(HINT);
    expect(field().compareDocumentPosition(table()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("words the button of every finding by the field: to myself while it is empty, there while it holds something", async () => {
    await open();
    const empty = ["Send a test to myself", "Send a test to myself", "Send a test to myself"];
    expect(testButtons()).toEqual(empty);
    await write("s");
    expect(testButtons()).toEqual(["Send a test there", "Send a test there", "Send a test there"]);
    await write("   ");
    expect(testButtons()).toEqual(empty);
    await write("");
    expect(testButtons()).toEqual(empty);
  });

  it("sends another address in the body alone, and says that the test was sent without saying where", async () => {
    await open();
    await press(row(TITLE).getByRole("button", { name: "Send a test to myself" }));
    await write(`  ${OTHER} `);
    await press(row(TITLE).getByRole("button", { name: "Send a test there" }));
    expect(requests()).toEqual([["", undefined], ["", { email: OTHER }]]);
    expect(sent.every(({ path }) => !path.includes("@"))).toBe(true);
    expect(screen.getByText("The test was sent")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(OTHER);
    expect(field()).toHaveValue(OTHER); // it stays for the next finding
    expect(screen.getByText("Sent today: 6 of 50")).toBeInTheDocument();
  });

  it.each([
    [422, "validation_error", "That is not a valid email address."],
    [429, "test_cap", "Too many tests to other addresses today. Try again tomorrow."],
    [503, "mail_server", "The mail server did not take the mail. Try again in a few minutes."],
  ])("says a refusal (%i) of a test to another address at the field, until the address is changed", async (status, code, message) => {
    server.breaks = { what: "test", status, code, message };
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    await open();
    await write(OTHER);
    await press(row(TITLE).getByRole("button", { name: "Send a test there" }));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(field()).toHaveAccessibleDescription(`${message} ${HINT}`);
    expect(within(table()).queryByText(message)).toBeNull(); // not under the finding as well
    expect(seen).toHaveBeenCalledWith({ block: "nearest" }); // a finding far below must not hide it
    await write(`${OTHER}m`);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field()).not.toHaveAttribute("aria-invalid");
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("takes the refusal from the field when a test is pressed again, and says it under the finding for one’s own address", async () => {
    await open();
    await write(OTHER);
    server.breaks = { what: "test", status: 503, code: "mail_server", message: "The mail server refused it." };
    await press(row(TITLE).getByRole("button", { name: "Send a test there" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The mail server refused it.");
    await press(row(TITLE).getByRole("button", { name: "Send a test there" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await write("");
    server.breaks = { what: "test", status: 503, code: "mail_server", message: "The mail server refused it." };
    await press(row(TITLE).getByRole("button", { name: "Send a test to myself" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(row(TITLE).getByText("The mail server refused it.")).toBeInTheDocument();
  });

  it("keeps the address nowhere: the field is empty when the page is loaded again", async () => {
    const view = await open();
    await write(OTHER);
    await press(row(TITLE).getByRole("button", { name: "Send a test there" }));
    view.unmount();
    await open();
    expect(field()).toHaveValue("");
    const stored = [window.localStorage, window.sessionStorage].flatMap((store) => Object.keys(store).map((key) => `${key}=${store.getItem(key)}`));
    expect([...stored, document.cookie, window.location.href].filter((one) => one.includes("sam.reader"))).toEqual([]);
  });

  it("breaks none of the rules of accessibility that a program can tell, with a refusal at the field", async () => {
    vi.useRealTimers();
    server.breaks = { what: "test", status: 422, code: "validation_error", message: "That is not a valid email address." };
    render(<ToastProvider><NewFindings /></ToastProvider>);
    await screen.findByRole("table", { name: "The findings and their mails" });
    await expectAccessible();
    fireEvent.change(field(), { target: { value: OTHER } });
    fireEvent.click(row(TITLE).getByRole("button", { name: "Send a test there" }));
    await screen.findByRole("alert");
    await expectAccessible();
  });

  it("breaks none of the rules of accessibility that a program can tell", async () => {
    vi.useRealTimers();
    render(<ToastProvider><NewFindings /></ToastProvider>);
    await screen.findByRole("table", { name: "The findings and their mails" });
    await expectAccessible();
    fireEvent.click(row(TITLE).getByRole("button", { name: "Send to 12 people" }));
    await expectAccessible();
  });
});
