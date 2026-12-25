import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO } from "@/components/layout/SiteFooter";
import { TO_READ } from "@/components/layout/rooms";
import { SECTIONS } from "@/components/learn/anchors";
import { POSTS } from "@/content/findings";
import { feed } from "@/lib/seo/feed";
import { ABOUT, answerOf, guideCopy, guideMarkdown, llms, llmsFull, pathOf, postCopy, postMarkdown, titleOf } from "@/lib/seo/markdown";
import { SITE_NAME, SITE_URL, absolute } from "@/lib/site";
import { addresses, linked } from "./reading";

const ROOT = path.resolve(__dirname, "../../../..");
const APP = path.join(ROOT, "frontend/src/app");
const FILES = { "llms.txt": llms(), "llms-full.txt": llmsFull(), "learn.md": guideCopy(), ...Object.fromEntries(POSTS.map((post) => [`${post.slug}.md`, postCopy(post)])) };

/** Whether something in this repository answers at an address of the site. */
function answers(address: string): boolean {
  const { pathname } = new URL(address);
  const slug = /^\/findings\/([a-z0-9-]+)(?:\.md)?$/.exec(pathname)?.[1];
  return slug ? POSTS.some((post) => post.slug === slug) : ["page.tsx", "route.ts"].some((file) => existsSync(path.join(APP, pathname, file)));
}

describe("llms.txt", () => {
  const text = llms();

  it("has the form of the proposal: one title, a quoted summary, words, and then sections that are lists of links", () => {
    const [top, ...sections] = text.split(/^(?=## )/m);
    expect(top.startsWith(`# ${SITE_NAME}\n\n> ${ABOUT.what}\n\n`)).toBe(true);
    expect(text.match(/^# /gm)).toHaveLength(1);
    expect(text).not.toMatch(/^###/m);
    for (const section of sections) {
      expect(section.trimEnd()).toMatch(/^## [^\n]+\n\n(?:[^-#\n][^\n]*\n\n)?(?:- \[[^\]\n]+\]\(https:\/\/[^)\s]+\): [^\n]+(?:\n|$))+$/);
    }
  });

  it("lists every public page, every part of the guide, and every post with its answer", () => {
    const links = linked(text);
    for (const page of ["/", "/about", "/privacy", ...TO_READ.map(({ href }) => (href === "/learn" ? "/learn.md" : href)), ...SECTIONS.map(({ id }) => `/learn#${id}`)]) expect(links).toContain(absolute(page));
    for (const post of POSTS) expect(text).toContain(`- [${titleOf(post)}](${absolute(pathOf(post))}.md): ${answerOf(post)}\n`);
    expect(links).toContain(REPO);
    expect(text).toContain(`${(Buffer.byteLength(llmsFull()) / 1024).toFixed(0)} KB`);
  });

  it("says what the site is in the words of the README", () => {
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    for (const said of Object.values(ABOUT)) expect(readme).toContain(said);
  });
});

describe("llms-full.txt", () => {
  it("holds the guide and every post, each whole and under its address", () => {
    for (const page of [guideMarkdown(), ...POSTS.map(postMarkdown)]) expect(llmsFull()).toContain(page);
    for (const page of ["/learn", ...POSTS.map(pathOf)]) expect(llmsFull()).toContain(`\nThe page: ${absolute(page)}\n`);
  });
});

describe("the copy of a post", () => {
  it("leads to the copies of all other posts, and to the list of everything", () => {
    for (const post of POSTS) {
      const links = linked(postCopy(post));
      expect(links.filter((address) => /\/findings\/.+\.md$/.test(address))).toEqual(POSTS.filter((other) => other !== post).map((other) => `${absolute(pathOf(other))}.md`));
      expect(postCopy(post).trimEnd().endsWith(absolute("/llms.txt"))).toBe(true);
    }
  });
});

describe.each(Object.entries({ ...FILES, "feed.xml": feed() }))("%s", (_, text) => {
  it("has no placeholder left", () => {
    expect(text).not.toMatch(/\{[^{}\n]*\}|\bundefined\b|\bNaN\b|\[object /);
  });

  it("gives every address whole, and every one of the site leads somewhere", () => {
    expect(linked(text).filter((address) => !/^https:\/\/[^/]+/.test(address))).toEqual([]);
    const own = addresses(text.replace(/&(?:quot|lt|gt);/g, " ")).filter((address) => address.startsWith(SITE_URL));
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((address) => !answers(address))).toEqual([]);
  });
});

it("llms.txt leads only to the site and to the repository", () => {
  expect(addresses(llms()).filter((address) => !address.startsWith(SITE_URL) && !address.startsWith(REPO))).toEqual([]);
});
