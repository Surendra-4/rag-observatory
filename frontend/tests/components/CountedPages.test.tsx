import { act, render } from "@testing-library/react";
import { readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { countedPage, useCountedPages } from "@/components/layout/useCountedPages";
import { POSTS } from "@/content/findings";
import { setToken } from "@/lib/auth/token";
import { CHAPTER_SLUGS, GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import { noteWhatTheServerSays } from "@/lib/serverSays";
import { count, PAGES_WITH_PIPELINES, SENT_BY_PAGES } from "@/lib/usage";

vi.mock("@/lib/usage", async (original) => ({ ...(await original<typeof import("@/lib/usage")>()), count: vi.fn() }));
beforeEach(() => vi.mocked(count).mockClear());

/** Every address of the app, with something in place of what changes from one to the next. */
const ADDRESSES = readdirSync(path.resolve(__dirname, "../../src/app"), { recursive: true, encoding: "utf8" })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => `/${file.replace(/\/?page\.tsx$/, "").replace("learn/[slug]", "learn/chunking").replace("[slug]", "chunk-size").replace(/\[\w+\]/, "some-1")}`);

// The Privacy page names every page that is counted. "About", "Support" and "Terms" are not among them, nor the pages a mail leads to.
// A chapter of "How it works" and its glossary count as that page.
it("counts every page but the ways in, the pages a mail leads to, About, Support, Terms, the admin’s own and those that show the kit, and never says which file, post or chapter", () => {
  const counted = ADDRESSES.map((address) => [address, countedPage(address)] as const);
  const course = [...CHAPTER_SLUGS.map(chapterPath), GLOSSARY_PATH];
  expect([...course, "/learn/nope"].map(countedPage)).toEqual([...course.map(() => "learn"), null]);
  expect(counted.filter(([, page]) => page === null).map(([address]) => address).filter((address) => !address.startsWith("/kit")).sort())
    .toEqual(["/about", "/admin", "/auth/callback", "/login", "/newsletter/confirm", "/newsletter/stop", "/reset", "/signup", "/support", "/terms"]);
  const withPipelines: readonly string[] = PAGES_WITH_PIPELINES; // not all written yet, and counted only where the server has them
  expect(counted.filter(([address]) => !course.includes(address)).flatMap(([, page]) => page ?? []).filter((page) => !withPipelines.includes(page)).sort()).toEqual([...SENT_BY_PAGES.page_read.kinds].sort());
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

// Counting asks the server whether it counts, so an address that is no page here may not begin it.
it("counts a page for pipelines only once the server has said that it has them", () => {
  setToken("someone’s");
  const page = render(<Frame at="/learn" known />);
  page.rerender(<Frame at="/build" known />);
  page.rerender(<Frame at="/learn" known />);
  expect(vi.mocked(count).mock.calls).toEqual([LEARN, LEARN]);
  page.rerender(<Frame at="/evaluate" known />);
  act(() => noteWhatTheServerSays({ pipelines: true }));
  page.rerender(<Frame at="/build" known />);
  expect(vi.mocked(count).mock.calls.slice(2)).toEqual([["page_read", { kind: "evaluate" }], ["page_read", { kind: "build" }]]);
  act(() => noteWhatTheServerSays({}));
  setToken(null);
});
