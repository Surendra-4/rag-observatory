import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { Header } from "@/components/layout/Header";
import { documentsApi, statusApi } from "@/lib/api";
import { AskProvider } from "@/lib/ask/AskContext";

const now = vi.hoisted(() => ({ path: "/files", is_admin: false }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "authenticated", ready: true, user: { id: "u", email: "sam@example.com", name: "Sam", is_admin: now.is_admin }, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }) }));
vi.mock("@/components/layout/StatusBadge", () => ({ StatusBadge: () => null }));

beforeEach(() => {
  now.is_admin = false;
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
const roomsButton = () => screen.getByRole("button", { name: "Rooms" });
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

  it("are in a menu, the same five, with the open one marked", async () => {
    await at("/files/doc_1");
    expect(items()).toEqual([]);
    fireEvent.click(roomsButton());
    expect(items().map((item) => [item.textContent, item.getAttribute("href"), item.getAttribute("aria-current")])).toEqual([
      ["Ask", "/ask", null], ["Files", "/files", "page"], ["Indexes", "/indexes", null], ["How it works", "/learn", null], ["Findings", "/findings", null],
    ]);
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

  it("is not there on Ask, which has a box of its own", async () => {
    await at("/ask");
    expect(askButton()).toBeNull();
  });
});

describe("the account menu", () => {
  it("holds a member's pages, and marks the one that is open", async () => {
    await at("/dashboard");
    expect(accountLinks()).toEqual([]);
    fireEvent.click(accountButton());
    expect(accountLinks().map((link) => [link.textContent, link.getAttribute("href"), link.getAttribute("aria-current")])).toEqual([
      ["Account", "/account", null], ["Dashboard", "/dashboard", "page"], ["Settings", "/settings", null], ["About", "/about", null], ["Privacy", "/privacy", null],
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

  it("holds the same pages for the admin", async () => {
    now.is_admin = true;
    await at("/files");
    fireEvent.click(accountButton());
    expect(accountLinks().map((link) => link.textContent)).toEqual(["Account", "Dashboard", "Settings", "About", "Privacy"]);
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
