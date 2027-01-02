import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { Header } from "@/components/layout/Header";
import { RoomsMenu } from "@/components/layout/RoomsMenu";
import { HEADING_ID, QUESTION_ID } from "@/components/ask/heading";
import { documentsApi, statusApi } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";

const now = vi.hoisted(() => ({ path: "/files", is_admin: false, visitor: false }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: now.visitor ? "anonymous" : "authenticated", ready: true, user: now.visitor ? null : { id: "u", email: "sam@example.com", name: "Sam", is_admin: now.is_admin }, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }) }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

beforeEach(() => {
  now.is_admin = false;
  now.visitor = false;
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function at(path: string) {
  now.path = path;
  await act(async () => { render(<AskProvider><Header /></AskProvider>); });
}

const nav = () => within(screen.getByRole("navigation", { name: "Main" }));
const accountButton = () => screen.getByRole("button", { name: "Account: Sam" });
const askButton = () => screen.queryByRole("button", { name: "Ask your files" });
const roomsButton = () => screen.getByRole("button", { name: "Menu" });
// Not the rooms, and not the name at the top, which leads home.
const accountLinks = () => screen.getAllByRole("link").filter((link) => !link.closest("nav") && link.getAttribute("href") !== "/");

describe("the rooms", () => {
  it("are five, in order, on every page", async () => {
    await at("/account");
    expect(nav().getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Ask", "/ask"], ["Files", "/files"], ["Indexes", "/indexes"], ["How it works", "/learn"], ["Findings", "/findings"],
    ]);
  });

  it.each([
    ["/files", "Files", "page"],
    ["/files/doc_0123456789abcdef", "Files", "true"],
    ["/ask", "Ask", "page"],
    ["/indexes", "Indexes", "page"],
    ["/learn", "How it works", "page"],
    ["/findings", "Findings", "page"],
    ["/findings/chunk-size", "Findings", "true"],
  ])("at %s, %s alone is marked", async (path, room, mark) => {
    await at(path);
    const marked = nav().getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
    expect(marked.map((link) => [link.textContent, link.getAttribute("aria-current")])).toEqual([[room, mark]]);
  });

  it.each(["/dashboard", "/account", "/filesystem"])("at %s, none is marked", async (path) => {
    await at(path);
    expect(nav().getAllByRole("link").some((link) => link.hasAttribute("aria-current"))).toBe(false);
  });
});

it("a question that is longer than the server takes is not sent from there, and the field says why", async () => {
  await at("/files");
  await act(async () => { fireEvent.click(askButton()!); });
  const field = screen.getByLabelText("Question");
  fireEvent.change(field, { target: { value: "a".repeat(2001) } });
  await act(async () => { fireEvent.submit(field.closest("form")!); });
  expect(field).toHaveValue("a".repeat(2001)); // still there, and so is the panel
  expect(field).toHaveAccessibleDescription("A question can have at most 2,000 characters. Shorten it to ask it. 2,001 of 2,000 characters");
});

it("the Tab key comes to the rooms, the question and the account in the order they stand in, the menu of a phone before the name", async () => {
  await at("/files");
  const stops = [roomsButton(), screen.getByRole("link", { name: "The RAG Observatory home" }), nav().getByRole("link", { name: "Ask" }), nav().getByRole("link", { name: "Findings" }), askButton()!, accountButton()];
  expect(stops.toSorted((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))).toEqual(stops);
});

describe("the rooms on a phone", () => {
  const items = () => screen.queryAllByRole("menuitem");
  /** What an entry is called: its name, without the line under it. */
  const named = (item: HTMLElement) => document.getElementById(item.getAttribute("aria-labelledby")!)!.textContent;

  it("are in a menu, the same five, with the open one marked", async () => {
    await at("/files/doc_1");
    expect(items()).toEqual([]);
    fireEvent.click(roomsButton());
    expect(items().map((item) => [named(item), item.getAttribute("href"), item.getAttribute("aria-current")])).toEqual([
      ["Ask", "/ask", null], ["Files", "/files", "page"], ["Indexes", "/indexes", null], ["How it works", "/learn", null], ["Findings", "/findings", null],
    ]);
  });

  it("say under each name what is there, as its description and not as its name", async () => {
    await at("/files");
    fireEvent.click(roomsButton());
    expect(screen.getByRole("menuitem", { name: "Files" })).toHaveAccessibleDescription("Add the files you want to search");
    expect(items().every((item) => document.getElementById(item.getAttribute("aria-describedby")!)!.textContent)).toBe(true);
  });

  it("say to a visitor which of them need an account, and to a member nothing of it", () => {
    now.visitor = true;
    render(<RoomsMenu />);
    fireEvent.click(roomsButton());
    const lines = () => items().map((item) => [named(item), document.getElementById(item.getAttribute("aria-describedby")!)!.textContent!.endsWith("Needs an account")]);
    expect(lines()).toEqual([["Ask", true], ["Files", true], ["Indexes", true], ["How it works", false], ["Findings", false]]);

    cleanup();
    now.visitor = false;
    render(<RoomsMenu />);
    fireEvent.click(roomsButton());
    expect(lines().some(([, account]) => account)).toBe(false);
  });

  it("are gone through with the arrow keys, and left with Escape, back on the button", async () => {
    await at("/files");
    fireEvent.click(roomsButton());
    expect(items()[0]).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(items()[1]).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(items()).toEqual([]);
    expect(roomsButton()).toHaveFocus();
  });
});

// It is there once a way to give is set when the site is built, as the page itself is (SupportPage.test.tsx).
describe("the Support page", () => {
  const support = () => within(screen.getByRole("banner")).queryByRole("link", { name: "Support" });
  const inMenu = () => {
    fireEvent.click(roomsButton());
    return screen.getAllByRole("menuitem").map((item) => [document.getElementById(item.getAttribute("aria-labelledby")!)!.textContent, item.getAttribute("href"), item.getAttribute("aria-current")]);
  };
  const FIVE = ["Ask", "Files", "Indexes", "How it works", "Findings"];
  afterEach(() => { vi.unstubAllEnvs(); });

  describe.each([
    ["GitHub Sponsors", { NEXT_PUBLIC_GITHUB_SPONSORS_URL: "https://github.com/sponsors/someone" }],
    ["UPI", { NEXT_PUBLIC_UPI_ID: "someone@example", NEXT_PUBLIC_UPI_NAME: "Some One" }],
  ])("with %s set", (_, ways) => {
    beforeEach(() => { for (const [name, value] of Object.entries(ways)) vi.stubEnv(name, value); });

    it("has a link in the top row, after the rooms and not one of them, before the question and the account", async () => {
      await at("/files");
      expect(support()).toHaveAttribute("href", "/support");
      expect(support()).not.toHaveAttribute("aria-current");
      expect(nav().getAllByRole("link").map((link) => link.textContent)).toEqual(FIVE);
      const stops = [nav().getByRole("link", { name: "Findings" }), support()!, askButton()!, accountButton()];
      expect(stops.toSorted((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))).toEqual(stops);
    });

    it("looks like a room there, open or not", async () => {
      await at("/files");
      // But for its size, which the row of rooms has as a whole, and what it keeps free beside it.
      const lookOf = (link: HTMLElement) => link.className.split(" ").filter((name) => !/^text-\[|hidden$|me-/.test(name));
      expect(lookOf(support()!)).toEqual(lookOf(nav().getByRole("link", { name: "Ask" })));
      const open = lookOf(nav().getByRole("link", { name: "Files" }));
      cleanup();
      await at("/support");
      expect(lookOf(support()!)).toEqual(open);
      expect(support()).toHaveAttribute("aria-current", "page");
      expect(nav().getAllByRole("link").some((link) => link.hasAttribute("aria-current"))).toBe(false);
    });

    it("comes last in the menu of a phone, and is marked there when it is open", async () => {
      await at("/files");
      const items = inMenu();
      expect(items.map(([name]) => name)).toEqual([...FIVE, "Support"]);
      expect(items.at(-1)).toEqual(["Support", "/support", null]);
      cleanup();
      await at("/support");
      expect(inMenu().filter(([, , current]) => current)).toEqual([["Support", "/support", "page"]]);
    });
  });

  it("is named nowhere without one", async () => {
    for (const name of ["NEXT_PUBLIC_GITHUB_SPONSORS_URL", "NEXT_PUBLIC_UPI_ID", "NEXT_PUBLIC_UPI_NAME"]) vi.stubEnv(name, "");
    await at("/files");
    expect(inMenu().map(([name]) => name)).toEqual(FIVE);
    expect(document.body.innerHTML).not.toMatch(/support/i);
  });
});

describe("asking", () => {
  it.each(["/files", "/files/doc_1", "/indexes", "/learn", "/dashboard", "/account"])("is one press away at %s, with the place to look in", async (path) => {
    await at(path);
    fireEvent.click(askButton()!);
    const panel = within(screen.getByRole("dialog", { name: "Ask your files" }));
    expect(panel.getByRole("textbox", { name: "Question" })).toHaveFocus();
    expect(panel.getByRole("combobox", { name: "Look in" })).toHaveValue("all");
    expect(panel.getByRole("button", { name: "Ask" })).toBeInTheDocument();
  });

  it("keeps what was typed when the panel is closed", async () => {
    await at("/files");
    fireEvent.click(askButton()!);
    fireEvent.change(screen.getByRole("textbox", { name: "Question" }), { target: { value: "How long is the notice" } });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(askButton()!);
    expect(screen.getByRole("textbox", { name: "Question" })).toHaveValue("How long is the notice");
  });

  it("puts the keyboard into the box of the page on Ask, and opens no second one over it", async () => {
    now.path = "/ask";
    await act(async () => { render(<AskProvider><Header /><h1 id={HEADING_ID} tabIndex={-1}>What would you like to know?</h1><textarea id={QUESTION_ID} aria-label="Question" /></AskProvider>); });
    expect(askButton()).not.toHaveAttribute("aria-haspopup"); // it is not said to open anything
    expect(askButton()).not.toHaveAttribute("aria-expanded");
    fireEvent.click(askButton()!);
    expect(screen.getByRole("textbox", { name: "Question" })).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leads to what the room says to do first where there is no file to ask yet, and so no box", async () => {
    now.path = "/ask";
    await act(async () => { render(<AskProvider><Header /><h1 id={HEADING_ID} tabIndex={-1}>Add your first file.</h1></AskProvider>); });
    fireEvent.click(askButton()!);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });
});

describe("the account menu", () => {
  it("holds a member's pages, and marks the one that is open", async () => {
    await at("/dashboard");
    expect(accountLinks()).toEqual([]);
    fireEvent.click(accountButton());
    expect(accountLinks().map((link) => [link.textContent, link.getAttribute("href"), link.getAttribute("aria-current")])).toEqual([
      ["Account", "/account", null], ["Dashboard", "/dashboard", "page"], ["Settings", "/settings", null], ["About", "/about", null], ["Privacy", "/privacy", null], ["Terms", "/terms", null],
    ]);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("says who is signed in, and is named after them", async () => {
    await at("/files");
    fireEvent.click(accountButton());
    const menu = screen.getByRole("dialog", { name: "Sam" });
    expect(menu).toHaveTextContent("sam@example.com");
    expect(menu).toContainElement(screen.getByRole("button", { name: "Sign out" }));
  });

  it("changes the theme, also with the arrow keys", async () => {
    await at("/files");
    fireEvent.click(accountButton());
    const themes = () => within(screen.getByRole("radiogroup", { name: "Theme" }));
    const chosen = () => themes().getByRole("radio", { checked: true });
    expect(chosen()).toHaveAccessibleName("Match my device");
    act(() => chosen().focus());
    fireEvent.keyDown(chosen(), { key: "ArrowLeft" });
    expect(chosen()).toHaveAccessibleName("Dark");
    expect(chosen()).toHaveFocus();
    expect([window.localStorage.getItem("rag_theme"), document.documentElement.classList.contains("dark")]).toEqual(["dark", true]);
    fireEvent.click(themes().getByRole("radio", { name: "Light" }));
    expect([window.localStorage.getItem("rag_theme"), document.documentElement.classList.contains("dark")]).toEqual(["light", false]);
    window.localStorage.clear();
  });

  it("closes once one of its pages was chosen", async () => {
    await at("/files");
    fireEvent.click(accountButton());
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(accountLinks()).toEqual([]);
  });

  it("has the admin’s own page first for the admin, and the same pages after it", async () => {
    now.is_admin = true;
    await at("/files");
    fireEvent.click(accountButton());
    expect(accountLinks().map((link) => link.textContent)).toEqual(["Admin", "Account", "Dashboard", "Settings", "About", "Privacy", "Terms"]);
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin");
  });

  it("names the admin’s page to nobody else", async () => {
    await at("/files");
    fireEvent.click(accountButton());
    expect(screen.queryByText(/admin/i)).toBeNull();
    expect(document.querySelector('a[href="/admin"]')).toBeNull();
  });

  it("closes with Escape, and gives the focus back to its button", async () => {
    await at("/files");
    fireEvent.click(accountButton());
    screen.getByRole("link", { name: "Dashboard" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(accountLinks()).toEqual([]);
    expect(accountButton()).toHaveFocus();
  });

  it("closes when the focus moves on to the page, and stays open while it moves inside", async () => {
    await at("/files");
    fireEvent.click(accountButton());
    act(() => screen.getByRole("link", { name: "Account" }).focus());
    act(() => screen.getByRole("link", { name: "Dashboard" }).focus());
    expect(accountButton()).toHaveAttribute("aria-expanded", "true");
    act(() => nav().getByRole("link", { name: "Files" }).focus());
    expect(accountButton()).toHaveAttribute("aria-expanded", "false");
  });
});

it("can be skipped: the first link on the page leads to what is below it", async () => {
  now.path = "/files";
  await act(async () => { render(<AppFrame><h1>Files</h1></AppFrame>); });
  const [first] = screen.getAllByRole("link");
  expect(first).toHaveAccessibleName("Skip to the page");
  const below = document.querySelector(first.getAttribute("href")!);
  expect(below).toBe(screen.getByRole("main"));
  expect(below).toHaveAttribute("tabindex", "-1");
});
