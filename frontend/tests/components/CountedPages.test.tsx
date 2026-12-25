import { render } from "@testing-library/react";
import { readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { countedPage, useCountedPages } from "@/components/layout/useCountedPages";
import { POSTS } from "@/content/findings";
import { setToken } from "@/lib/auth/token";
import { count, SENT_BY_PAGES } from "@/lib/usage";

vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), count: vi.fn() }));
beforeEach(() => vi.mocked(count).mockClear());

/** Every address of the app, with something in place of what changes from one to the next. */
const ADDRESSES = readdirSync(path.resolve(__dirname, "../../src/app"), { recursive: true, encoding: "utf8" })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => `/${file.replace(/\/?page\.tsx$/, "").replace("[slug]", "chunk-size").replace(/\[\w+\]/, "some-1")}`);

// The Privacy page names every page that is counted. "About" and "Support" are not among them.
it("counts every page but the ways in, About, Support and those that show the kit, and never says which file or post", () => {
  const counted = ADDRESSES.map((address) => [address, countedPage(address)] as const);
  expect(counted.filter(([, page]) => page === null).map(([address]) => address).filter((address) => !address.startsWith("/kit")).sort())
    .toEqual(["/about", "/auth/callback", "/login", "/reset", "/signup", "/support"]);
  expect(counted.flatMap(([, page]) => page ?? []).sort()).toEqual([...SENT_BY_PAGES.page_read.kinds].sort());
  expect(countedPage("/files/lease.pdf")).toBe("file");
  expect(countedPage("/findings/chunk-size")).toBe("post");
  expect(countedPage("/toString")).toBeNull();
  // No post was read where there is none.
  expect(["/findings/nope", "/findings/toString", "/findings/feed.xml"].map(countedPage)).toEqual([null, null, null]);
});

const Frame = ({ at, known }: { at: string; known: boolean }) => { useCountedPages(at, known); return null; };

const LEARN = ["page_read", { kind: "learn" }];
const FILE = ["page_read", { kind: "file" }];

it("knows every post", () => {
  expect(POSTS.map(({ slug }) => countedPage(`/findings/${slug}`))).toEqual(POSTS.map(() => "post"));
});

it("counts a page once for a visit of someone who is not signed in, and again once they are", () => {
  setToken(null);
  const page = render(<Frame at="/learn" known />);
  for (const at of ["/findings/chunk-size", "/learn", "/findings/which-index", "/", "/learn"]) page.rerender(<Frame at={at} known />);
  expect(vi.mocked(count).mock.calls).toEqual([LEARN, ["page_read", { kind: "post" }], ["page_read", { kind: "home" }]]);
  setToken("someone’s");
  for (const at of ["/files", "/learn", "/files", "/learn"]) page.rerender(<Frame at={at} known />);
  expect(vi.mocked(count).mock.calls.slice(3)).toEqual([["page_read", { kind: "files" }], LEARN, ["page_read", { kind: "files" }], LEARN]);
  setToken(null);
});

it("counts a page once someone signed in comes to it and it is known who they are, and again when they come back", () => {
  setToken("someone’s");
  const page = render(<Frame at="/learn" known={false} />);
  expect(count).not.toHaveBeenCalled();
  page.rerender(<Frame at="/learn" known />);
  page.rerender(<Frame at="/learn" known={false} />); // signed in on that page
  page.rerender(<Frame at="/learn" known />);
  page.rerender(<Frame at="/files/lease.pdf" known />);
  page.rerender(<Frame at="/login" known />);
  page.rerender(<Frame at="/learn" known />);
  expect(vi.mocked(count).mock.calls).toEqual([LEARN, FILE, LEARN]);
  setToken(null);
});
