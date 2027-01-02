import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame } from "@/components/layout/AppFrame";
import { documentsApi, statusApi } from "@/lib/api";
import { noteSignIn } from "@/lib/auth/beenHere";
import { safeNext } from "@/lib/utils/paths";

// Who may open which page. The frame only lets people in: what a member may not
// do on a page they can open is for that page to say.

/** "someone": it is not known yet whether they are signed in. "someone new": another tab has just signed in, and the server is asked who that is. */
type Visitor = "nobody" | "someone" | "someone new" | "a member" | "the admin";

const now = vi.hoisted(() => ({ path: "/", visitor: "nobody", replace: vi.fn() }));

vi.mock("@/lib/auth/AuthContext", () => ({
  useAuth: () => {
    if (now.visitor.startsWith("someone")) return { status: "loading", ready: now.visitor === "someone new", user: null, logout: () => {} };
    const user = now.visitor === "nobody" ? null : { id: "u", email: "sam@example.com", is_admin: now.visitor === "the admin" };
    return { status: user ? "authenticated" : "anonymous", ready: true, user, logout: () => {} };
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => now.path, useRouter: () => ({ replace: now.replace, push: () => {} }), useSearchParams: () => new URLSearchParams(window.location.search) }));

beforeEach(() => {
  window.localStorage.clear();
  now.replace.mockReset();
  vi.spyOn(statusApi, "getStatus").mockRejectedValue(new Error("offline"));
  vi.spyOn(documentsApi, "listDocuments").mockResolvedValue({ documents: [], total_documents: 0, total_chunks: 0, request_id: "r" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** Go to `address` as `visitor`, and say what becomes of it. */
async function open(address: string, visitor: Visitor): Promise<"opens" | "nothing yet"> {
  window.history.replaceState(null, "", address);
  now.path = window.location.pathname;
  now.visitor = visitor;
  await act(async () => { render(<AppFrame>the page</AppFrame>); });
  return screen.queryByText("the page") ? "opens" : "nothing yet";
}

const READING = ["/learn", "/findings", "/findings/chunk-size", "/about", "/privacy", "/terms"];
const ROOMS = [["Ask", "/ask"], ["Files", "/files"], ["Indexes", "/indexes"], ["How it works", "/learn"], ["Findings", "/findings"]];
/** Of the foot for visitors and of the way in, while a member could be the reader: where the browser holds a sign-in it is not shown. */
const NOT_FOR_MEMBERS = "[[data-signed-in]_&]:hidden";
const SHEETS = ["/login", "/signup", "/reset", "/auth/callback"];
const EVERYONE = ["/", ...SHEETS, ...READING];
const SIGNED_IN = ["/files", "/files/doc_0123456789abcdef", "/ask", "/indexes", "/dashboard", "/account", "/settings", "/admin"];

describe("a visitor who is not signed in", () => {
  it.each(EVERYONE)("opens %s", async (path) => {
    expect(await open(path, "nobody")).toBe("opens");
    expect(now.replace).not.toHaveBeenCalled();
  });

  it.each(SIGNED_IN)("is sent from %s to sign in, where someone has signed in on this browser, and back to it afterwards", async (path) => {
    noteSignIn();
    expect(await open(path, "nobody")).toBe("nothing yet");
    expect(now.replace.mock.calls).toEqual([[`/login?next=${encodeURIComponent(path)}`]]);
  });

  it.each(SIGNED_IN)("is sent from %s to make an account, where nobody has signed in on this browser", async (path) => {
    expect(await open(path, "nobody")).toBe("nothing yet");
    expect(now.replace.mock.calls).toEqual([[`/signup?next=${encodeURIComponent(path)}`]]);
  });

  it("comes back to the very address: the tab, the mode and the place on the page", async () => {
    await open("/dashboard?tab=traces&page=2#slowest", "nobody");
    const [to] = now.replace.mock.calls[0];
    expect(safeNext(new URL(to, window.location.origin).searchParams.get("next"))).toBe("/dashboard?tab=traces&page=2#slowest");
  });

  it("is not sent anywhere before it is known whether they are signed in", async () => {
    expect(await open("/files", "someone")).toBe("nothing yet");
    expect(now.replace).not.toHaveBeenCalled();
  });
});

describe.each(["a member", "the admin"] as const)("%s", (who) => {
  it.each([...EVERYONE, ...SIGNED_IN])("opens %s", async (path) => {
    expect(await open(path, who)).toBe("opens");
  });
});

const top = () => screen.getByRole("banner");
const linksIn = (place: HTMLElement) => within(place).queryAllByRole("link").map((link) => [link.getAttribute("aria-label") ?? link.textContent, link.getAttribute("href")]);
const signIn = () => within(top()).queryByRole("link", { name: "Sign in" });

describe("the header", () => {
  /** What it is made of, down to the last class, but for what says where the reader is: the page that is marked, and the way back to it. */
  const madeOf = () => {
    const header = top().cloneNode(true) as HTMLElement;
    for (const link of header.querySelectorAll("a")) {
      link.removeAttribute("aria-current");
      if (link.textContent === "Sign in") {
        link.setAttribute("href", "/login");
        link.removeAttribute("rel");
      }
      // The room that is open has its colour and its line, and nothing by which it would be wider than another time.
      link.className = link.className.split(" ").filter((name) => !/^(hover:)?after:|^text-accent$/.test(name)).join(" ");
    }
    for (const button of header.querySelectorAll("button")) for (const name of ["aria-haspopup", "aria-expanded"]) button.removeAttribute(name);
    return header.outerHTML;
  };
  const BROKEN = "/no-such-page";

  it.each([["nobody", [...EVERYONE, BROKEN]], ["a member", [...SIGNED_IN, ...EVERYONE, BROKEN]], ["someone", [...SIGNED_IN, ...EVERYONE, BROKEN]]] as const)("is the same for %s on every page, whatever the page is", async (who, pages) => {
    const seen = new Map<string, string[]>();
    for (const page of pages) {
      await open(page, who);
      seen.set(madeOf(), [...(seen.get(madeOf()) ?? []), page]);
      cleanup();
    }
    expect([...seen.values()]).toEqual([[...pages]]);
  });

  it.each(["/ask", "/files", "/learn", "/login", BROKEN])("stands over the page and not in it at %s, once, with the page it can be skipped to", async (path) => {
    await open(path, "a member");
    expect(screen.getAllByRole("banner")).toHaveLength(1);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByRole("main")).not.toContainElement(top());
    expect(screen.getByRole("link", { name: "Skip to the page" })).toHaveAttribute("href", `#${screen.getByRole("main").id}`);
  });

  // Crawlers are not sent to one sign-in address for every page there is.
  it.each([["/ask", "/login?next=%2Fask", "nofollow"], ["/files", "/login?next=%2Ffiles", "nofollow"], ["/learn", "/login?next=%2Flearn", "nofollow"], ["/", "/login", null]])("leads from %s to the sign-in page, and back", async (path, to, rel) => {
    await open(path, "nobody");
    expect(signIn()).toHaveAttribute("href", to);
    expect(signIn()!.getAttribute("rel")).toBe(rel);
  });

  it.each([["/login", "page"], ["/signup", null], ["/reset", null], ["/auth/callback", null]])("takes along from %s where they were going, and marks the sign-in page there", async (path, current) => {
    await open(`${path}?next=%2Ffiles%3Ftype%3DPDF`, "nobody");
    expect(signIn()).toHaveAttribute("href", "/login?next=%2Ffiles%3Ftype%3DPDF");
    expect(signIn()?.getAttribute("aria-current") ?? null).toBe(current);
    cleanup();
    await open(`${path}?next=https%3A%2F%2Fother.example`, "nobody");
    expect(signIn()).toHaveAttribute("href", "/login");
  });

  // They are not signed in yet when the page is drawn. The mark on the page says that they are about to be (tests/unit/carryOver).
  it("shows no way in to someone who is just coming back from Google or GitHub", async () => {
    await open("/auth/callback", "someone");
    expect(signIn()!.parentElement).toHaveClass(NOT_FOR_MEMBERS);
    expect(signIn()!.parentElement!.previousElementSibling).toHaveClass("hidden", "[[data-signed-in]_&]:flex");
  });
});

describe("a page to read", () => {
  it.each(READING)("at %s has the way in for a visitor, and the foot of the pages for visitors", async (path) => {
    await open(path, "nobody");
    expect(linksIn(top())).toEqual([["The RAG Observatory home", "/"], ...ROOMS, ["Sign in", `/login?next=${encodeURIComponent(path)}`]]);
    expect(linksIn(screen.getByRole("navigation", { name: "Footer" })).slice(0, 8)).toEqual([...ROOMS, ["About", "/about"], ["Privacy", "/privacy"], ["Terms", "/terms"]]);
    expect(screen.getByRole("contentinfo").parentElement).not.toHaveClass(NOT_FOR_MEMBERS);
    expect(documentsApi.listDocuments).not.toHaveBeenCalled();
  });

  it.each(READING)("at %s has the same top as every room for a member, and no foot", async (path) => {
    await open(path, "a member");
    const here = linksIn(top());
    expect(within(top()).getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(within(top()).getByRole("button", { name: /^Account:/ })).toBeInTheDocument();
    expect(within(top()).getByRole("button", { name: "Ask your files" })).toBeInTheDocument();
    expect(screen.queryByRole("contentinfo")).toBeNull();
    document.body.replaceChildren();
    await open("/files", "a member");
    expect(here).toEqual(linksIn(top()));
  });

  it.each(READING)("at %s is there before it is known who reads it, with nothing that could be wrong for them", async (path) => {
    expect(await open(path, "someone")).toBe("opens");
    // The way in is there for a visitor from the first paint. A browser that holds a sign-in does not show it, but keeps the place of what a member has there.
    expect(linksIn(top())).toEqual([["The RAG Observatory home", "/"], ...ROOMS, ["Sign in", `/login?next=${encodeURIComponent(path)}`]]);
    expect(signIn()!.parentElement).toHaveClass(NOT_FOR_MEMBERS);
    expect(signIn()!.parentElement!.previousElementSibling).toHaveClass("hidden", "[[data-signed-in]_&]:flex");
    expect(now.replace).not.toHaveBeenCalled();
    // So the page is served, and a crawler finds the rest of the site at its foot. A member is not shown it.
    expect(document.querySelector('a[href="/admin"]')).toBeNull();
    expect(linksIn(screen.getByRole("navigation", { name: "Footer" }))).toEqual(expect.arrayContaining([["About", "/about"], ["Privacy", "/privacy"], ["Terms", "/terms"]]));
    expect(screen.getByRole("contentinfo").parentElement).toHaveClass(NOT_FOR_MEMBERS);
    document.body.replaceChildren();
    expect(await open(path, "someone new")).toBe("opens");
    expect(screen.queryByRole("contentinfo")).toBeNull();
    expect(signIn()).toBeNull();
  });

  it("has the Support page at its top from the start, before the way in, where a way to give is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "https://github.com/sponsors/someone");
    const support = ["Support", "/support"];
    now.visitor = "someone";
    for (const path of ["/support", ...READING, ...SIGNED_IN]) {
      now.path = path;
      const served = document.createElement("div");
      served.innerHTML = renderToString(<AppFrame>the page</AppFrame>);
      expect(linksIn(served.querySelector("header")!)).toEqual([["The RAG Observatory home", "/"], ...ROOMS, support, ["Sign in", `/login?next=${encodeURIComponent(path)}`]]);
    }
    await open("/support", "nobody");
    expect(linksIn(top())).toEqual([["The RAG Observatory home", "/"], ...ROOMS, support, ["Sign in", "/login?next=%2Fsupport"]]);
    document.body.replaceChildren();
    await open("/support", "a member");
    expect(linksIn(top())).toEqual([["The RAG Observatory home", "/"], ...ROOMS, support]);
  });

  it("is served with a foot, and a room without", () => {
    now.visitor = "someone";
    const served = (path: string) => { now.path = path; return renderToString(<AppFrame>the page</AppFrame>); };
    for (const path of READING) expect(served(path)).toMatch(/<footer.*href="\/about".*href="\/privacy".*href="\/terms"/);
    for (const path of SIGNED_IN) expect(served(path)).not.toContain("<footer");
  });

  it.each(["nobody", "a member"] as const)("can be skipped to by %s from the first link on it", async (who) => {
    await open("/privacy", who);
    const [first] = screen.getAllByRole("link");
    expect(first).toHaveAccessibleName("Skip to the page");
    expect(document.querySelector(first.getAttribute("href")!)).toBe(screen.getByRole("main"));
    expect(screen.getByRole("main")).toHaveTextContent("the page");
  });

  it("keeps what a member was typing on the way there and back", async () => {
    now.path = "/files";
    now.visitor = "a member";
    const askHere = () => fireEvent.click(screen.getByRole("button", { name: "Ask your files" }));
    const question = () => document.getElementById("header-question");
    const page = render(<AppFrame>the page</AppFrame>);
    await act(async () => askHere());
    await act(async () => { fireEvent.change(question()!, { target: { value: "How long is the notice" } }); });
    await act(async () => askHere()); // and closes it
    for (const path of [...READING, "/files"]) {
      now.path = path;
      await act(async () => { page.rerender(<AppFrame>{path}</AppFrame>); });
      expect(screen.getByRole("main")).toHaveTextContent(path);
      await act(async () => askHere());
      expect(question()).toHaveValue("How long is the notice");
      await act(async () => askHere());
    }
  });
});

describe("Back to a place that a plain link led to, as “Skip to the page” does", () => {
  /** The browser is at an entry in its history, and says so. One that it made itself has no state. */
  const entered = (address: string, state: object | null) => {
    window.history.replaceState(state, "", address);
    const told = vi.spyOn(window.history, "replaceState");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state })); });
    return told.mock.calls;
  };

  it.each(["nobody", "a member"] as const)("works for %s, because the router is told of the address as soon as they are there", async (who) => {
    await open("/privacy", who);
    expect(entered("/privacy?from=mail#main", null)).toEqual([[null, "", "/privacy?from=mail#main"]]);
    expect(now.replace).not.toHaveBeenCalled();
  });

  it("is up to the router where the entry is its own", async () => {
    await open("/indexes", "a member");
    expect(entered("/indexes#main", { __NA: true })).toEqual([]);
    expect(now.replace).not.toHaveBeenCalled();
  });

  it("puts that page up again when the router was never told", async () => {
    await open("/files", "a member");
    expect(entered("/indexes?file=notes#main", null)).toEqual([]);
    expect(now.replace.mock.calls).toEqual([["/indexes?file=notes#main"]]);
  });
});
