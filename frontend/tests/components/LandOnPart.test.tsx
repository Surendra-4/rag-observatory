import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { forgetArrival, useLandOnPart } from "@/components/layout/useLandOnPart";
import { documentsApi, statusApi } from "@/lib/api";

// A full load of an address such as /account#usage: the part is drawn after the browser has looked for it.

const now = vi.hoisted(() => ({ path: "/account" }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => ({ status: "authenticated", ready: true, user: { id: "u", email: "sam@example.com", is_admin: false }, logout: () => {} }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams() }));

/** How far down the screen each part stands, by its id. */
const tops = new Map<string, number>();
const put: string[] = [];

beforeEach(() => {
  forgetArrival();
  tops.clear();
  put.length = 0;
  now.path = "/account";
  window.history.replaceState(null, "", "/account#usage");
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { top: tops.get(this.id) ?? 900, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
  });
  // Putting a part on the screen brings it to the top of it.
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    put.push(this.id);
    tops.set(this.id, 0);
  });
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
});

afterEach(() => {
  vi.restoreAllMocks();
  window.scrollTo(0, 0);
  window.history.replaceState(null, "", "/");
});

function Page({ parts = [] as string[] }) {
  useLandOnPart(now.path);
  return <>{parts.map((id) => <section key={id} id={id} tabIndex={-1} />)}</>;
}

function Plain() {
  useLandOnPart(now.path);
  return <section id="usage" />;
}

/** Lets what waits for the next frame happen. */
const frame = () => act(async () => { await new Promise((done) => setTimeout(done, 60)); });

describe("a page loaded at an address that names a part of it", () => {
  it("brings the part on the screen once it is drawn, and gives it the focus", async () => {
    const page = render(<Page />);
    await frame();
    expect(put).toEqual([]);

    page.rerender(<Page parts={["usage"]} />);
    await frame();

    expect(put).toEqual(["usage"]);
    expect(document.activeElement?.id).toBe("usage");
  });

  it("lets the keyboard go on from a part that takes no focus of itself, as a panel of the settings", () => {
    const { container } = render(<Plain />);
    const part = container.querySelector("section")!;
    expect(part).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(part);
  });

  it("keeps it there while what stands above it is still arriving", async () => {
    const page = render(<Page parts={["usage"]} />);
    expect(put).toEqual(["usage"]);

    tops.set("usage", 240); // something grew above it
    page.rerender(<Page parts={["above", "usage"]} />);
    await frame();

    expect(put).toEqual(["usage", "usage"]);
  });

  it.each([["the wheel", "wheel"], ["a finger", "touchstart"], ["a press", "pointerdown"], ["a key", "keydown"]])("lets the reader be once they have taken over with %s", async (_, type) => {
    const page = render(<Page parts={["usage"]} />);
    window.dispatchEvent(new Event(type));

    tops.set("usage", 240);
    page.rerender(<Page parts={["above", "usage"]} />);
    await frame();

    expect(put).toEqual(["usage"]);
  });

  it("brings up a part that the browser could only get half way, as the page was still short then", () => {
    window.scrollTo(0, 100);
    tops.set("usage", 400);
    render(<Page parts={["usage"]} />);
    expect(put).toEqual(["usage"]);
  });

  it("does not move a reader who is already elsewhere on the page", async () => {
    window.scrollTo(0, 700);
    render(<Page parts={["usage"]} />);
    await frame();
    expect(put).toEqual([]);
  });

  it("is only for the address that was loaded: not for one that a link leads to later", async () => {
    const page = render(<Page />);
    now.path = "/files";
    page.rerender(<Page />);
    now.path = "/account";
    page.rerender(<Page parts={["usage"]} />);
    await frame();
    expect(put).toEqual([]);
  });

  it("does nothing where the address names none", async () => {
    window.history.replaceState(null, "", "/account");
    render(<Page parts={["usage"]} />);
    await frame();
    expect(put).toEqual([]);
  });

  it("is what the frame around every page does", async () => {
    await act(async () => { render(<AppFrame><section id="usage" tabIndex={-1} /></AppFrame>); });
    await frame();
    expect(put).toEqual(["usage"]);
  });
});
