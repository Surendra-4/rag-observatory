import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { forgetAdminTold, setAdminTold } from "@/lib/adminTold";
import { documentsApi, statusApi, type AuthUser } from "@/lib/api";

const now = vi.hoisted(() => ({ path: "/files", user: null as AuthUser | null }));
vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: now.user ? "authenticated" : "anonymous", ready: true, user: now.user, noAnswer: null, accountDeleted: false, stillOpen: null, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }) }));
const usage = vi.hoisted(() => ({ counting: vi.fn(), count: vi.fn() }));
vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), ...usage }));

const ANN: AuthUser = { id: "ann", email: "ann@example.com", name: "Ann", provider: "local", email_verified: true, is_admin: false, created_at: "2026-11-02T09:00:00+00:00" };
const KEY = "rag_admin_told_ann";

beforeEach(() => {
  window.localStorage.clear();
  Object.assign(now, { path: "/files", user: ANN });
  usage.counting.mockReset().mockResolvedValue({ server: true, here: false }); // only this note, unless a test says otherwise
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
const note = () => screen.queryByRole("complementary", { name: "What the admin of this site can see" });
const counting = () => screen.queryByRole("complementary", { name: "Counting how the site is used" });

describe("the note about what the admin can see", () => {
  it("tells an account that was there before, above the page, in every room until it is put away", async () => {
    const { goTo } = await open();
    expect(note()).toHaveTextContent("The admin of this site can now see each account’s name, email address and how much it is used. You can turn the counting off in Account.");
    expect(note()!.parentElement).toBe(screen.getByRole("main"));
    expect(note()!.nextElementSibling).toHaveTextContent("the page");
    await goTo("/ask");
    expect(note()).toHaveClass("px-4");
    await goTo("/dashboard");
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(note()).toBeNull();
    expect(screen.getByRole("main")).toHaveFocus();
    expect(window.localStorage.getItem(KEY)).toBe("yes");
    await goTo("/files");
    expect(note()).toBeNull();
  });

  it("goes with the way to what the admin sees too", async () => {
    await open();
    const link = screen.getByRole("link", { name: "What the admin sees" });
    expect(link).toHaveAttribute("href", "/privacy#admin");
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(note()).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBe("yes");
  });

  it("is for each account of a browser, and forgotten with it", async () => {
    setAdminTold("ann");
    const first = await open();
    expect(note()).toBeNull();
    first.unmount();
    now.user = { ...ANN, id: "ben" };
    const second = await open();
    expect(note()).toBeInTheDocument();
    second.unmount();
    forgetAdminTold("ann");
    now.user = ANN;
    await open();
    expect(note()).toBeInTheDocument();
  });

  it.each([
    ["2026-12-28T23:59:59+00:00", true], ["2026-12-29T00:00:00Z", true], ["2026-12-29T23:59:59+00:00", true], ["2026-12-29T23:59:59", true],
    ["2026-12-30T00:00:00Z", false], ["2026-12-30T00:00:00", false], ["2027-01-05T10:00:00+00:00", false], ["2026-12-30T01:00:00+05:30", true], [null, true],
  ])("is for an account made up to the end of 29 December 2026 in UTC, the day the page came (made %s)", async (created_at, told) => {
    now.user = { ...ANN, created_at };
    await open();
    expect(note() !== null).toBe(told);
  });

  it("is never for the admin", async () => {
    now.user = { ...ANN, is_admin: true };
    await open();
    expect(note()).toBeNull();
  });

  it("is not on the home page or a page to read, nor for a visitor", async () => {
    for (const path of ["/", "/learn", "/findings", "/privacy"]) {
      const { unmount } = await open(path);
      expect(note()).toBeNull();
      unmount();
    }
    now.user = null;
    await open("/learn");
    expect(note()).toBeNull();
  });

  it("stands beside the note about counting where both are due, and each goes by its own button", async () => {
    usage.counting.mockResolvedValue({ server: true, here: true });
    await open();
    expect(counting()!.nextElementSibling).toBe(note());
    expect(note()!.nextElementSibling).toHaveTextContent("the page");
    fireEvent.click(screen.getAllByRole("button", { name: "Got it" })[1]);
    expect(note()).toBeNull();
    expect(counting()).toBeInTheDocument();
    expect(window.localStorage.getItem("rag_usage_told_ann")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(counting()).toBeNull();
  });

  it("stays away for as long as the page is there in a browser that stores nothing", async () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    const { goTo } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await goTo("/ask");
    expect(note()).toBeNull();
    act(() => forgetAdminTold("ann"));
  });
});
