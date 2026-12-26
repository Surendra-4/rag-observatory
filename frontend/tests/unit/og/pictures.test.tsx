import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as about from "@/app/about/opengraph-image";
import * as home from "@/app/opengraph-image";
import * as findings from "@/app/findings/opengraph-image";
import * as finding from "@/app/findings/[slug]/opengraph-image";
import * as learn from "@/app/learn/opengraph-image";
import * as chapter from "@/app/learn/[slug]/opengraph-image";
import * as glossary from "@/app/learn/glossary/opengraph-image";
import * as privacy from "@/app/privacy/opengraph-image";
import * as support from "@/app/support/opengraph-image";
import { WHO } from "@/components/about/AboutPage";
import { Crest } from "@/components/brand/Logo";
import { EntryChart } from "@/components/findings/EntryChart";
import { WHY } from "@/components/support/SupportPage";
import { COURSE } from "@/content/course";
import { POSTS } from "@/content/findings";
import { dayInWords } from "@/lib/findings/posts";
import { firstSentence, plainText } from "@/lib/findings/text";
import { PLATE_INKS } from "@/lib/og/engraving";
import { INKS } from "@/lib/og/paper";
import { HomePicture, PostPicture } from "@/lib/og/pictures";
import { pictureOf } from "@/lib/og/post";

const read = (file: string) => readFileSync(path.resolve(process.cwd(), "src", file), "utf8");
/** What stands in a drawing, without the spaces: there each word has a place of its own. */
const words = (node: ReactNode) => {
  const at = document.createElement("div");
  at.innerHTML = renderToStaticMarkup(node);
  return (at.textContent ?? "").replace(/\s+/g, "");
};
const close = (text: string) => text.replace(/\s+/g, "");

/** Every page that is there to be read without an account, with the file of its picture. */
const PAGES = [
  { path: "/", page: "page.tsx", file: home, draw: () => home.default() },
  { path: "/learn", page: "learn/page.tsx", file: learn, draw: () => learn.default() },
  { path: "/learn/glossary", page: "learn/glossary/page.tsx", file: glossary, draw: () => glossary.default() },
  { path: "/findings", page: "findings/page.tsx", file: findings, draw: () => findings.default() },
  { path: "/about", page: "about/page.tsx", file: about, draw: () => about.default() },
  { path: "/privacy", page: "privacy/page.tsx", file: privacy, draw: () => privacy.default() },
  ...COURSE.map(({ slug }) => ({ path: `/learn/${slug}`, page: "learn/[slug]/page.tsx", file: chapter, draw: () => chapter.default({ params: Promise.resolve({ slug }) }) })),
  { path: "/support", page: "support/page.tsx", file: support, draw: () => support.default() },
  ...POSTS.map(({ slug }) => ({ path: `/findings/${slug}`, page: "findings/[slug]/page.tsx", file: finding, draw: () => finding.default({ params: Promise.resolve({ slug }) }) })),
];

describe("the picture of a public page", () => {
  // The Support page is there once a way to give is set.
  beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_GITHUB_SPONSORS_URL", "https://github.com/sponsors/Surendra-4"); });
  afterEach(() => { vi.unstubAllEnvs(); });
  // A letter that the typefaces lack would be asked of another company's server, in the build. What comes with the library is a `data:` address.
  const load = globalThis.fetch;
  const asked = vi.fn((address: string) => Promise.reject(new Error(`A picture asks nobody for anything, and not for ${address}.`)));
  beforeEach(() => vi.stubGlobal("fetch", (address: RequestInfo | URL, options?: RequestInit) => (String(address).startsWith("data:") ? load(address, options) : asked(String(address)))));

  it.each(PAGES)("is drawn from what is in the repo: $path", async ({ page, file, draw }) => {
    expect(existsSync(path.resolve(process.cwd(), "src/app", page))).toBe(true);
    expect(file).toMatchObject({ size: { width: 1200, height: 630 }, contentType: "image/png", alt: expect.stringContaining("The RAG Observatory") });

    const answer = await draw();
    const png = Buffer.from(await answer.arrayBuffer());
    expect(answer.headers.get("content-type")).toBe("image/png");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
    // WhatsApp shows none that is heavier than 600 KB. A plain sheet would be lighter than 20.
    expect(png.length).toBeGreaterThan(20_000);
    expect(png.length).toBeLessThan(300_000);
    expect(asked).not.toHaveBeenCalled();
  });

  it("is made in the build for every post and every chapter, and for no other address", () => {
    expect(chapter.generateStaticParams()).toEqual(COURSE.map(({ slug }) => ({ slug })));
    expect(chapter.dynamicParams).toBe(false);
    expect(finding.generateStaticParams()).toEqual(POSTS.map(({ slug }) => ({ slug })));
    expect(finding.dynamicParams).toBe(false);
  });

  it("says what its page says", () => {
    expect(words(<HomePicture />)).toContain(close("Learn how AI finds its answers."));
    expect(read("components/home/Opening.tsx").replace(/<br[^>]*>/, "")).toContain("Learn how AI finds its answers.");
    const said = (alt: string, title: string) => alt.slice(title.length + 2, alt.indexOf(". The RAG Observatory"));
    expect(read("components/learn/anchors.ts")).toContain(said(learn.alt, "How it works"));
    expect(read("components/learn/anchors.ts")).toContain(glossary.alt.slice("Glossary. ".length, glossary.alt.indexOf(" How it works, The RAG Observatory")));
    expect(read("components/privacy/PrivacyPage.tsx")).toContain(said(privacy.alt, "Privacy"));
    expect(read("app/findings/page.tsx").replace("retrieval-augmented generation (RAG)", "RAG")).toContain(said(findings.alt, "Findings"));
    expect(about.alt).toContain(WHO);
    expect(support.alt).toContain(WHY);
  });
});

describe.each(POSTS)("the picture of the post $slug", (post) => {
  const { title, answer, date, results: { facts } } = post;
  const picture = words(<PostPicture post={post} />);

  it("has its question, its result with the number, its day and where it is from", () => {
    for (const text of [plainText(title, facts), plainText(firstSentence(answer), facts), dayInWords(date), "Findings · The RAG Observatory"]) expect(picture).toContain(close(text));
  });

  it("has the chart that stands beside it in the list, with the same numbers", () => {
    const listed = document.createElement("div");
    listed.innerHTML = renderToStaticMarkup(<EntryChart post={post} />);
    const texts = [...listed.querySelectorAll("text, figcaption, span")].map((one) => close(one.textContent ?? ""));
    expect(texts.length).toBeGreaterThan(2);
    for (const text of texts) expect(picture).toContain(text);
  });

  it("is told in words, for its page", () => {
    const { url, alt, width, height } = pictureOf(post);
    expect(url).toBe(`/findings/${post.slug}/opengraph-image`);
    expect([width, height]).toEqual([1200, 630]);
    expect(alt).toContain(plainText(title, facts));
    expect(alt).toContain(plainText(firstSentence(answer), facts));
    // X takes no more than 420 characters.
    expect(alt.length).toBeLessThanOrEqual(420);
  });
});

describe("the inks of the pictures", () => {
  const light = (sheet: string, block: RegExp) => new Map([...sheet.match(block)![1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
  const site = light(read("app/globals.css"), /:root \{([^}]*)\}/);

  it("are the site's in the light", () => {
    for (const [name, ink] of Object.entries(INKS)) expect([name, ink]).toEqual([name, `rgb(${site.get(name)})`]);
  });

  it("are those of its plates", () => {
    const plates = light(read("components/plates/plates.module.css"), /\.plate \{([^}]*)\}/);
    const [coral, deep] = ["accent", "accent-strong"].map((name) => site.get(name)!.split(" ").map(Number));
    const inkOf = (value: string): string => {
      const [, plate] = /^var\(--plate-([\w-]+)\)$/.exec(value) ?? [];
      if (plate) return inkOf(plates.get(`plate-${plate}`)!);
      if (value.startsWith("color-mix")) return `rgb(${coral.map((one, i) => Math.round(one * 0.72 + deep[i] * 0.28)).join(" ")})`;
      return value.replace(/var\(--([\w-]+)\)/, (_, name: string) => site.get(name)!);
    };
    expect(plates.get("plate-line")).toContain("var(--accent)) 72%, rgb(var(--accent-strong))");
    for (const [name, ink] of Object.entries(PLATE_INKS)) expect([name, ink]).toEqual([name, inkOf(plates.get(`plate-${name}`)!)]);
  });

  it("draw the crest of the header, line for line", () => {
    const lines = (node: ReactNode) => [...renderToStaticMarkup(node).matchAll(/ d="([^"]+)"/g)].map(([, d]) => d);
    expect(lines(<HomePicture />)).toEqual(lines(<Crest />));
  });
});
