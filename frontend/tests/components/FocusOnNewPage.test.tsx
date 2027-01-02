import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { documentsApi, statusApi } from "@/lib/api";

// A link that is followed inside the site takes the focus away with its page.

const now = vi.hoisted(() => ({ path: "/privacy" }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "authenticated", ready: true, user: { id: "u", email: "sam@example.com", is_admin: false }, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams() }));

afterEach(() => {
  vi.restoreAllMocks();
  now.path = "/privacy";
});

const frame = () => act(async () => { await new Promise((done) => setTimeout(done, 60)); });

async function open() {
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
  const page = (text: React.ReactNode) => <AppFrame>{text}</AppFrame>;
  const view = render(page(<a href="/account">Your account</a>));
  await frame();
  return { go: async (path: string, text: React.ReactNode) => { now.path = path; view.rerender(page(text)); await frame(); } };
}

describe("a new page", () => {
  it("does not take the focus when it is the page that was loaded", async () => {
    await open();
    expect(document.activeElement).toBe(document.body);
  });

  it("takes the focus when the link that led there is gone with the old one", async () => {
    const { go } = await open();
    screen.getByRole("link", { name: "Your account" }).focus();
    await go("/account", <p>Account</p>);
    expect(document.activeElement?.id).toBe("main");
  });

  it("goes to the part of the new page that the link named", async () => {
    const { go } = await open();
    screen.getByRole("link", { name: "Your account" }).focus();
    window.history.replaceState(null, "", "/account#usage");
    await go("/account", <section id="usage" />);
    expect(document.activeElement?.id).toBe("usage");
    window.history.replaceState(null, "", "/");
  });

  it("gives it again where what took it went with the old page", async () => {
    const { go } = await open();
    screen.getByRole("link", { name: "Your account" }).focus();
    window.history.replaceState(null, "", "/account#usage");
    // For a moment the part of that name is still the old page's.
    await go("/account", <section key="old" id="usage" />);
    await go("/account", <section key="new" id="usage" />);
    await act(async () => { await new Promise((done) => setTimeout(done, 400)); });
    expect(document.activeElement?.id).toBe("usage");
    window.history.replaceState(null, "", "/");
  });

  it("leaves the focus where the page itself has put it", async () => {
    const { go } = await open();
    await go("/account", <input aria-label="Name" autoFocus />);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
  });
});
