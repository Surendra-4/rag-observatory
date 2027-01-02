import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({ path: "/ask", auth: {} as object, replace: vi.fn(), notFound: vi.fn(() => { throw new Error("there is no page here"); }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => now.path, useRouter: () => ({ replace: now.replace, push: vi.fn() }), useSearchParams: () => new URLSearchParams(""), notFound: now.notFound,
}));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => now.auth }));

import NotFound from "@/app/not-found";
import { AppFrame } from "@/components/layout/AppFrame";
import { OnlyWithPipelines } from "@/components/layout/OnlyWithPipelines";
import { RoomLinks } from "@/components/layout/RoomLinks";
import { ROOMS, WITH_PIPELINES, kindOf, roomsOf } from "@/components/layout/rooms";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { TopBar } from "@/components/layout/TopBar";
import { WhereTo } from "@/components/layout/WhereTo";
import { authApi } from "@/lib/api";
import { hasPipelines, noteWhatTheServerSays } from "@/lib/serverSays";
import { standInForFetch } from "./studyServer";

const linksIn = (name: string) => within(screen.getByRole("navigation", { name })).getAllByRole("link").map((link) => link.textContent);
const AS_EVER = ["Ask", "Files", "Indexes", "How it works", "Findings"];
const WITH_BOTH = ["Ask", "Files", "Build", "Evaluate", "Indexes", "How it works", "Findings"];

/** What the server answers when it is asked how people sign in. */
let says: object;
let sent: ReturnType<typeof standInForFetch>;

beforeEach(() => {
  now.auth = { status: "authenticated", ready: true, user: { id: "u" } };
  says = {};
  sent = standInForFetch(() => ({ password: true, google: false, github: false, auth_required: true, request_id: "r", ...says }));
});
afterEach(() => {
  cleanup(); // before it changes under a page that is still there
  noteWhatTheServerSays({});
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  now.path = "/ask";
  now.replace.mockReset();
  vi.restoreAllMocks();
});

describe("Build and Evaluate", () => {
  it("are in no list of rooms until the server says that it has pipelines, and nothing is asked to find out", async () => {
    render(<><RoomLinks /><WhereTo /><SiteFooter /></>);
    expect(linksIn("Main")).toEqual(AS_EVER);
    expect(linksIn("Places to go")).toEqual(AS_EVER);
    expect(linksIn("Footer").slice(0, 7)).toEqual([...AS_EVER, "About", "Privacy"]); // the rooms, who makes the site, what is kept
    expect(sent).toEqual([]);

    await act(() => authApi.getProviders()); // as every page does, to know whether it counts
    expect(linksIn("Main")).toEqual(AS_EVER);

    says = { pipelines: true };
    await act(() => authApi.getProviders());
    expect(linksIn("Main")).toEqual(WITH_BOTH);
    expect(linksIn("Places to go")).toEqual(WITH_BOTH);
    expect(linksIn("Footer").slice(0, 9)).toEqual([...WITH_BOTH, "About", "Privacy"]);
  });

  it("take an account, as the rooms they stand beside", () => {
    expect(roomsOf(false)).toBe(ROOMS);
    for (const { href } of WITH_PIPELINES) expect([kindOf(href), kindOf(href, false)]).toEqual(["account", "reading"]);
    expect(kindOf("/p")).toBe("reading"); // the link to a pipeline is for everyone
  });
});

describe("the top of a page with all seven rooms", () => {
  const top = (pipelines: boolean, sponsors = "https://github.com/sponsors/someone") => {
    vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", sponsors);
    act(() => noteWhatTheServerSays(pipelines ? { pipelines } : {}));
    cleanup();
    render(<TopBar><button type="button">Your account</button></TopBar>);
    return screen.getByRole("banner");
  };
  /** The widths at which something in the row comes or goes: the room links, the menu in their place, and Support. */
  const comesAt = (banner: HTMLElement) => {
    const { getByRole } = within(banner);
    return [getByRole("navigation", { name: "Main" }), getByRole("button", { name: "Menu" }), getByRole("link", { name: "Support" })]
      .map((one) => [...one.className.matchAll(/(?:min-\[([\d.]+)rem\]:(?:block|hidden)|max-\[([\d.]+)rem\]:hidden)/g)].map(([, from, to]) => Math.round(Number(from ?? to) * 16)));
  };

  it("has Support after them, set apart as the reader is, and last in the menu of a phone", async () => {
    const { getAllByRole, getByRole } = within(top(true));
    expect(getAllByRole("link").map((link) => link.textContent).slice(1)).toEqual([...WITH_BOTH, "Support"]);
    fireEvent.click(getByRole("button", { name: "Menu" }));
    expect((await screen.findAllByRole("menuitem")).map((item) => document.getElementById(item.getAttribute("aria-labelledby")!)!.textContent)).toEqual([...WITH_BOTH, "Support"]);
  });

  /** A width as the code has it: in rem, so that larger letters bring the menu sooner. */
  const rem = (px: number) => `${px / 16}rem`;

  // Seven rooms, Support and a member's own things do not fit beside the name below 1000px.
  it.each([[false, 860, 920], [true, 1000, 1060]] as const)("with pipelines %s, all of the row comes at %i px, and stands closer together up to %i", (pipelines, comes, wide) => {
    const banner = top(pipelines);
    expect(comesAt(banner)).toEqual([[comes], [comes], [comes]]);
    const row = within(banner).getByRole("navigation", { name: "Main" }).querySelector("ul")!;
    expect(row).toHaveClass(`max-[${rem(wide - 0.02)}]:!gap-x-4`);
    expect(within(banner).getByRole("link", { name: "Support" })).toHaveClass(`min-[${rem(wide)}]:me-[1.125rem]`);
    expect(within(banner).getByRole("link", { name: "Support" }).parentElement).toHaveClass(`min-[${rem(comes)}]:max-[${rem(wide - 0.02)}]:!ml-4`, `min-[${rem(comes)}]:border-l`);
  });

  it("is as it was where there is no way to give", () => {
    const banner = top(true, "");
    expect(within(banner).queryByRole("link", { name: "Support" })).toBeNull();
    expect(banner.innerHTML).not.toMatch(/!gap-x-4|!ml-4/);
  });
});

describe("a page that is there only with pipelines", () => {
  const page = () => render(<OnlyWithPipelines><p>The room</p></OnlyWithPipelines>);

  it("shows itself once the server has said so", () => {
    act(() => noteWhatTheServerSays({ pipelines: true }));
    page();
    expect(screen.getByText("The room")).toBeInTheDocument();
    expect(now.notFound).not.toHaveBeenCalled();
  });

  it("is no page at all on a server without them", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => noteWhatTheServerSays({}));
    expect(hasPipelines()).toBe(false);
    expect(page).toThrow("there is no page here");
  });
});

it("asks the server itself when somebody comes straight to it", async () => {
  vi.resetModules(); // as a tab that has asked nothing yet
  const [{ OnlyWithPipelines: Only }, { hasPipelines: has }] = [await import("@/components/layout/OnlyWithPipelines"), await import("@/lib/serverSays")];
  expect(has()).toBeNull();
  says = { pipelines: true };
  render(<Only><p>The room</p></Only>);
  expect(screen.queryByText("The room")).toBeNull();
  await waitFor(() => expect(screen.getByText("The room")).toBeInTheDocument());
  expect(sent.map(({ path }) => path)).toEqual(["/api/v1/auth/providers"]);
});

// The packages that write these pages come later. None of them may be there for a server that has no pipelines.
it.each(["build", "evaluate", "p"])("the page /%s, once it is written, stands in OnlyWithPipelines", (room) => {
  const file = path.resolve(__dirname, `../../src/app/${room}/page.tsx`);
  if (existsSync(file)) expect(readFileSync(file, "utf8")).toMatch(/<OnlyWithPipelines>/);
});

describe.each(WITH_PIPELINES.map(({ href }) => href))("%s, for a visitor", (href) => {
  const nobody = { status: "anonymous", ready: true, user: null };
  beforeEach(() => { now.auth = nobody; now.path = href; });

  it("is an address with no page where the server has no pipelines, and asks for no account", () => {
    const { container } = render(<AppFrame><NotFound /></AppFrame>);
    // But for the way back, which "Sign in" carries on every page.
    const here = container.innerHTML.replace(encodeURIComponent(href), "");
    cleanup();
    now.path = "/no-such-page";
    expect(render(<AppFrame><NotFound /></AppFrame>).container.innerHTML.replace(encodeURIComponent(now.path), "")).toBe(here);
    expect(now.replace).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("leads to the way in, and back, once the server has said that it has them", () => {
    window.localStorage.clear(); // nobody has signed in on this browser: the way in is to make an account
    render(<AppFrame><p>The room</p></AppFrame>);
    expect(now.replace).not.toHaveBeenCalled();
    act(() => noteWhatTheServerSays({ pipelines: true }));
    expect(now.replace).toHaveBeenCalledWith(`/signup?next=${encodeURIComponent(href)}`);
    expect(screen.queryByText("The room")).toBeNull();
  });
});

describe("a build of the site", () => {
  it.each([
    ["together with a server that has none", { NEXT_PUBLIC_API_BASE_URL: "/" }, true, {}],
    ["together with a server where they are turned off", { NEXT_PUBLIC_API_BASE_URL: "/", RAG_PIPELINES__ENABLED: "false" }, true, {}],
    ["together with a server where they are turned on", { NEXT_PUBLIC_API_BASE_URL: "/", RAG_PIPELINES__ENABLED: "true" }, false, { PIPELINES_AS_BUILT: "yes" }],
    ["together with a server where they are turned on under the older name", { NEXT_PUBLIC_API_BASE_URL: "/", VFR_PIPELINES__ENABLED: "true" }, false, { PIPELINES_AS_BUILT: "yes" }],
    ["by itself, which does not know its server", { RAG_PIPELINES__ENABLED: "true" }, false, {}],
  ])("%s", async (_, settings, none, known) => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "");
    vi.stubEnv("RAG_PIPELINES__ENABLED", undefined);
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    vi.resetModules();
    const { default: config } = await vi.importActual<{ default: NextConfig }>("../../next.config");
    const { beforeFiles } = await config.rewrites!() as { beforeFiles: { source: string; destination: string }[] };
    const lead = beforeFiles.filter(({ destination }) => destination === "/no-page-here").map(({ source }) => source);
    expect(lead).toEqual(none ? [...WITH_PIPELINES.map(({ href }) => href), "/p"] : []);
    expect(existsSync(path.resolve(__dirname, "../../src/app/no-page-here"))).toBe(false);
    expect(config.env).toEqual({ ...known, EXAMPLE_VECTORS: expect.any(String) });
    // Next.js would read an older one in its place, without a word.
    expect(existsSync(path.resolve(__dirname, "../../next.config.mjs"))).toBe(false);
  });

  it("knows the rooms from the first paint where it was built with such a server, until the server says otherwise", async () => {
    vi.resetModules();
    const { hasPipelines: unknown } = await import("@/lib/serverSays");
    expect(unknown()).toBeNull();
    vi.stubEnv("PIPELINES_AS_BUILT", "yes");
    vi.resetModules();
    const { hasPipelines: known, noteWhatTheServerSays: note } = await import("@/lib/serverSays");
    expect(known()).toBe(true);
    note({});
    expect(known()).toBe(false);
  });
});
