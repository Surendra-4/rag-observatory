import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const nav = vi.hoisted(() => ({ pathname: "/login" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { PreviewNotice } from "@/components/layout/PreviewNotice";

const CARD_TEXT = "It has its own accounts and files, separate from the live site.";
const BADGE_TEXT = "Preview build: separate data";
const fetchMock = vi.fn();

function health(body: object) {
  return new Response(JSON.stringify({ status: "ok", app_version: "1", uptime_s: 1, request_id: "r", ...body }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  nav.pathname = "/login";
});

describe("PreviewNotice", () => {
  it("tells people on the sign-in and sign-up cards that a preview has its own accounts", async () => {
    fetchMock.mockImplementation(async () => health({ preview: true }));
    for (const page of ["/login", "/signup"]) {
      nav.pathname = page;
      const { unmount } = render(<PreviewNotice />);
      expect(await screen.findByText(CARD_TEXT)).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("This is a preview build.");
      expect(screen.queryByText(BADGE_TEXT)).not.toBeInTheDocument();
      unmount();
    }
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/health$/);
  });

  it("shows a slim badge inside the app", async () => {
    nav.pathname = "/ask";
    fetchMock.mockImplementation(async () => health({ preview: true }));
    render(<PreviewNotice />);
    expect(await screen.findByText(BADGE_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(CARD_TEXT)).not.toBeInTheDocument();
  });

  it.each([
    ["/", "sticky"],
    ["/learn", "sticky"],
    ["/privacy", "sticky"],
    ["/files", "fixed"],
  ])("at %s is %s, so that it covers no footer", async (page, held) => {
    nav.pathname = page;
    fetchMock.mockImplementation(async () => health({ preview: true }));
    render(<PreviewNotice />);
    await screen.findByText(BADGE_TEXT);
    expect(["sticky", "fixed"].filter((one) => screen.getByRole("status").classList.contains(one))).toEqual([held]);
  });

  it("asks the server once, however many pages are visited", async () => {
    fetchMock.mockImplementation(async () => health({ preview: true }));
    const { rerender } = render(<PreviewNotice />);
    await screen.findByText(CARD_TEXT);
    nav.pathname = "/files";
    rerender(<PreviewNotice />);
    expect(screen.getByText(BADGE_TEXT)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks again on the next page when the server could not be reached", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockImplementation(async () => health({ preview: true }));
    const { rerender } = render(<PreviewNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    nav.pathname = "/signup";
    rerender(<PreviewNotice />);
    expect(await screen.findByText(CARD_TEXT)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the live site", () => Promise.resolve(health({ preview: false }))],
    ["a server that does not say", () => Promise.resolve(health({}))],
    ["a server that cannot be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a server error", () => Promise.resolve(new Response("{}", { status: 500 }))],
  ])("shows nothing for %s, and takes no room", async (_, answer) => {
    fetchMock.mockImplementation(answer);
    render(<PreviewNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((settle) => setTimeout(settle, 0));
    const region = screen.getByRole("status");
    expect(region).toBeEmptyDOMElement();
    expect(region).not.toHaveAttribute("class");
  });
});
