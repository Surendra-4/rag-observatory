import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { documentsApi, statusApi, type AuthUser } from "@/lib/api";
import { forgetTold, setTold } from "@/lib/usageTold";

const now = vi.hoisted(() => ({ path: "/files", user: null as AuthUser | null }));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: now.user ? "authenticated" : "anonymous", ready: true, user: now.user, noAnswer: null, accountDeleted: false, stillOpen: null, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }) }));
const usage = vi.hoisted(() => ({ counting: vi.fn(), count: vi.fn() }));
vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), ...usage }));
// The other note that can stand at the top of a room has tests of its own (AdminNotice.test.tsx), which have both together.
vi.mock("@/components/layout/AdminNotice", () => ({ AdminNotice: () => null }));

const HOUR = 60 * 60_000;
const ANN: AuthUser = { id: "ann", email: "ann@example.com", name: "Ann", provider: "local", email_verified: true, is_admin: false, created_at: "2026-11-02T09:00:00+00:00" };
const KEY = "rag_usage_told_ann";

beforeEach(() => {
  window.localStorage.clear();
  Object.assign(now, { path: "/files", user: ANN });
  usage.counting.mockReset().mockResolvedValue({ server: true, here: true });
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
});
afterEach(() => vi.restoreAllMocks());

const page = () => <AppFrame><p>the page</p></AppFrame>;
const open = async (path = "/files") => {
  now.path = path;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(page()); });
  return { ...view, goTo: (next: string) => act(async () => { now.path = next; view.rerender(page()); }) };
};
const notice = () => screen.queryByRole("complementary", { name: "Counting how the site is used" });

describe("the note about counting", () => {
  it("tells an account that was there before, above the page and not over it, in every room until it is put away", async () => {
    const { goTo } = await open();
    expect(notice()).toHaveTextContent("The site now counts how it is used, to improve it. You can turn that off in Account.");
    expect(notice()!.parentElement).toBe(screen.getByRole("main"));
    expect(notice()!.nextElementSibling).toHaveTextContent("the page");
    await goTo("/ask");
    expect(notice()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(notice()).toBeNull();
    expect(screen.getByRole("main")).toHaveFocus();
    expect(window.localStorage.getItem(KEY)).toBe("yes");
    await goTo("/files");
    expect(notice()).toBeNull();
  });

  it("goes with the way to what is counted too", async () => {
    await open();
    const link = screen.getByRole("link", { name: "What is counted" });
    expect(link).toHaveAttribute("href", "/privacy#usage");
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(notice()).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBe("yes");
  });

  it("is for each account of a browser", async () => {
    setTold("ann");
    const { unmount } = await open();
    expect(notice()).toBeNull();
    unmount();
    now.user = { ...ANN, id: "ben" };
    await open();
    expect(notice()).toBeInTheDocument();
  });

  it.each([["with its time zone", (made: Date) => made.toISOString().replace("Z", "+00:00")], ["in UTC without saying so", (made: Date) => made.toISOString().replace("Z", "")]])(
    "is not for an account that was made just now, which read it where it was made (time sent %s)", async (_, sent) => {
      now.user = { ...ANN, created_at: sent(new Date(Date.now() - 5 * 60_000)) };
      const { unmount } = await open();
      expect(notice()).toBeNull();
      unmount();
      now.user = ANN; // the same one, days later
      await open();
      expect(notice()).toBeNull();
    },
  );

  // Signing up leads there, and whoever stays there for an hour is not to be told later that the site counts "now".
  it("is noted as read for an account that was made just now and lands on the home page", async () => {
    now.user = { ...ANN, created_at: new Date().toISOString() };
    const { unmount } = await open("/");
    expect(notice()).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBe("yes");
    unmount();
    window.localStorage.clear();
    now.user = ANN; // one from before is told in a room, and not there
    await open("/");
    expect(notice()).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("is for one that is a few hours old, and for one whose age the server does not say", async () => {
    for (const created_at of [new Date(Date.now() - 3 * HOUR).toISOString(), null]) {
      now.user = { ...ANN, created_at };
      const { unmount } = await open();
      expect(notice()).toBeInTheDocument();
      unmount();
    }
  });

  it.each([["the server counts nothing", { server: false, here: false }], ["the account has it off", { server: true, here: false }]])("is not shown where %s, and may be later", async (_, says) => {
    usage.counting.mockResolvedValue(says);
    now.user = { ...ANN, created_at: new Date().toISOString() };
    await open();
    expect(notice()).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("is not on the pages that everyone can read, nor for a visitor", async () => {
    for (const path of ["/", "/learn", "/findings", "/privacy"]) {
      const { unmount } = await open(path);
      expect(notice()).toBeNull();
      unmount();
    }
    now.user = null;
    await open("/learn");
    expect(notice()).toBeNull();
  });

  it("asks again on the next page when the server gave no answer", async () => {
    usage.counting.mockRejectedValueOnce(new Error("offline"));
    const { goTo } = await open();
    expect(notice()).toBeNull();
    await goTo("/ask");
    expect(notice()).toBeInTheDocument();
  });

  it("stays away for as long as the page is there in a browser that stores nothing", async () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    const { goTo } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await goTo("/ask");
    expect(notice()).toBeNull();
    act(() => forgetTold("ann"));
  });
});
