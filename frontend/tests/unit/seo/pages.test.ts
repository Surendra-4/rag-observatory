import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { Metadata } from "next";
import { afterAll, describe, expect, it, vi } from "vitest";
import sitemap from "@/app/sitemap";
import { kindOf } from "@/components/layout/rooms";
import { POSTS } from "@/content/findings";
import { CHAPTER_SLUGS, GLOSSARY_PATH } from "@/lib/learn/addresses";
import { HOME_PICTURE } from "@/lib/og/home";
import { SITE_NAME, SITE_URL, absolute } from "@/lib/site";

vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
// The Support page is there once a way to give is set. SupportPage.test.tsx looks at the site without one.
vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "https://github.com/sponsors/Surendra-4");
afterAll(() => { vi.unstubAllEnvs(); });

const APP = join(__dirname, "../../../src/app");
const files = readdirSync(APP, { recursive: true, encoding: "utf8" }).filter((file) => /(^|\/)page\.tsx$/.test(file));

type Head = Metadata & {
  title: string | { absolute: string };
  robots: { index: boolean; follow: boolean };
  alternates: { canonical: string; types: Record<string, unknown> };
  openGraph: { url: string; type: string; publishedTime?: string };
};

/** What a page.tsx says of itself, once for each page it makes. One that runs in the browser has it in the layout beside it. */
async function headsOf(file: string): Promise<{ path: string; head: Head }[]> {
  const folder = join(APP, file, "..");
  const path = `/${relative(APP, folder)}`;
  let page = await import(join(APP, file));
  if (!page.metadata && !page.generateMetadata && existsSync(join(folder, "layout.tsx"))) page = await import(join(folder, "layout.tsx"));
  if (!page.generateMetadata) return [{ path, head: page.metadata }];
  if (!path.includes("[slug]")) return [{ path, head: page.generateMetadata() }];
  const slugs = path.startsWith("/learn/") ? CHAPTER_SLUGS : POSTS.map(({ slug }) => slug);
  return Promise.all(slugs.map(async (slug) => ({ path: path.replace("[slug]", slug), head: await page.generateMetadata({ params: Promise.resolve({ slug }) }) })));
}

const pages = (await Promise.all(files.map(headsOf))).flat();
const found = pages.filter(({ head }) => head?.robots?.index);
const TO_FIND = ["/", "/learn", "/findings", "/about", "/support", "/privacy", ...CHAPTER_SLUGS.map((slug) => `/learn/${slug}`), GLOSSARY_PATH, ...POSTS.map(({ slug }) => `/findings/${slug}`)];

describe("the head of a page", () => {
  it("is looked at here for every page there is", () => {
    expect(files.length).toBeGreaterThan(15);
    expect(pages.map(({ path }) => path)).toEqual(expect.arrayContaining([...TO_FIND, "/ask", "/files/[id]", "/auth/callback"]));
  });

  it.each(pages)("$path has every part, and one clean address", ({ path, head }) => {
    // The address of a file's page is known when it is asked for: Next puts it in the place of "./".
    const address = path === "/files/[id]" ? "./" : absolute(path);
    if (address !== "./") {
      expect(address).toBe(new URL(address).href);
      expect(address).toMatch(/^https:\/\/[^?#]*$/);
      expect(address === `${SITE_URL}/` || !address.endsWith("/")).toBe(true);
    }
    const name = (typeof head.title === "string" ? head.title : head.title.absolute) || SITE_NAME;
    const { description } = head;
    expect(description).toMatch(/\S.*\.$/);
    expect(head.alternates.canonical).toBe(address);
    expect(head.openGraph).toMatchObject({ url: address, siteName: SITE_NAME, locale: "en_US", title: name, description });
    expect(head.twitter).toEqual({ card: "summary_large_image", title: name, description });
    // The picture is a file beside the page. Named here as well, it would take the place of that file: only a post and a chapter do so, for
    // an alt text of their own (lib/og/post.ts, lib/og/chapter.tsx), and a room, which has no such file.
    if (!head.robots.index) expect(head.openGraph).toHaveProperty("images", [HOME_PICTURE]);
    else if (path === GLOSSARY_PATH || ![`${SITE_URL}/findings/`, `${SITE_URL}/learn/`].some((under) => address.startsWith(under))) expect(head.openGraph).not.toHaveProperty("images");
    expect(head.twitter).not.toHaveProperty("images");
  });

  it.each(pages)("$path says whether it is there to be found", ({ path, head }) => {
    expect(head.robots).toEqual(TO_FIND.includes(path)
      ? { index: true, follow: true, "max-snippet": -1, "max-image-preview": "large", "max-video-preview": -1 }
      : { index: false, follow: true });
  });

  it("asks for no page to be found that a visitor cannot read", () => {
    expect(found.filter(({ path }) => kindOf(path) === "account")).toEqual([]);
  });

  it("is an article’s for a post, with its day", () => {
    for (const { slug, date } of POSTS) expect(pages.find(({ path }) => path === `/findings/${slug}`)!.head.openGraph).toMatchObject({ type: "article", publishedTime: date });
    expect(pages.filter(({ head }) => head.openGraph.type !== "website")).toHaveLength(POSTS.length);
  });

  it("names the feed and the Markdown copy where there is one", () => {
    const also = Object.fromEntries(pages.filter(({ head }) => Object.keys(head.alternates.types).length).map(({ path, head }) => [path, head.alternates.types]));
    const feed = { "application/atom+xml": [{ url: absolute("/findings/feed.xml"), title: "Findings · The RAG Observatory" }] };
    expect(also).toEqual({
      "/": { "text/markdown": absolute("/index.md") },
      "/learn": { "text/markdown": absolute("/learn.md") },
      ...Object.fromEntries([...CHAPTER_SLUGS.map((slug) => `/learn/${slug}`), GLOSSARY_PATH].map((page) => [page, { "text/markdown": absolute(`${page}.md`) }])),
      "/findings": feed,
      ...Object.fromEntries(POSTS.map(({ slug }) => [`/findings/${slug}`, { ...feed, "text/markdown": absolute(`/findings/${slug}.md`) }])),
    });
  });

  it("says nothing that another page says too", () => {
    const said = (part: (head: Head) => unknown) => new Set(found.map(({ head }) => JSON.stringify(part(head))));
    expect(said((head) => head.title).size).toBe(found.length);
    expect(said((head) => head.description).size).toBe(found.length);
    expect(new Set(pages.map(({ head }) => head.alternates.canonical)).size).toBe(pages.length);
  });

  it("leaves to the layout only what is the same everywhere", async () => {
    const { metadata } = await import("@/app/layout");
    expect(String(metadata.metadataBase)).toBe(`${SITE_URL}/`);
    // Next says "noindex" on a page that is not there. An "index" from here would contradict it.
    for (const own of ["robots", "alternates", "openGraph", "twitter"]) expect(metadata).not.toHaveProperty(own);
  });
});

describe("the sitemap", () => {
  const entries = sitemap();

  it("holds every page that is there to be found, once, and no other", () => {
    const paths = entries.map(({ url }) => url);
    expect(new Set(paths).size).toBe(paths.length);
    expect([...paths].sort()).toEqual(found.map(({ path }) => absolute(path)).sort());
    expect([...paths].sort()).toEqual(TO_FIND.map(absolute).sort());
  });

  it("dates a post by its own day, the list by its newest post, and nothing else", () => {
    const dated = Object.fromEntries(entries.filter(({ lastModified }) => lastModified).map(({ url, lastModified }) => [url, lastModified]));
    const newest = POSTS.map(({ date }) => date).sort().at(-1);
    expect(dated).toEqual({ [absolute("/findings")]: newest, ...Object.fromEntries(POSTS.map(({ slug, date }) => [absolute(`/findings/${slug}`), date])) });
  });
});
