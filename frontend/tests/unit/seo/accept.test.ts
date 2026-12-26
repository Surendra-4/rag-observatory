import type { NextConfig } from "next";
import { getRewrittenUrl, isRewrite, unstable_getResponseFromNextConfig as answerTo } from "next/experimental/testing/server";
import { NEXT_ROUTER_PREFETCH_HEADER, NEXT_ROUTER_SEGMENT_PREFETCH_HEADER, NEXT_ROUTER_STATE_TREE_HEADER, RSC_HEADER } from "next/dist/client/components/app-router-headers";
import { describe, expect, it, vi } from "vitest";
import { POSTS } from "@/content/findings";
import { CHAPTER_SLUGS, GLOSSARY_PATH } from "@/lib/learn/addresses";

// The address of a page gives its Markdown copy to a program that asks for one, and the page to everyone else.

const SITE = "https://app.example";
const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";

const config = async () => (await vi.importActual<{ default: NextConfig }>("../../../next.config")).default;

async function leadsTo(address: string, accept?: string): Promise<string | null> {
  const response = await answerTo({ url: SITE + address, nextConfig: await config(), headers: accept === undefined ? {} : { accept } });
  return isRewrite(response) ? getRewrittenUrl(response)!.replace(SITE, "") : null;
}

const COPIES = [["/", "/index.md"], ["/learn", "/learn.md"], ...[...CHAPTER_SLUGS.map((slug) => `/learn/${slug}`), GLOSSARY_PATH].map((page) => [page, `${page}/markdown`]), ...POSTS.map(({ slug }) => [`/findings/${slug}`, `/findings/${slug}/markdown`])];

describe("a page with a Markdown copy", () => {
  it.each(COPIES)("%s gives it to whoever asks for Markdown", async (page, copy) => {
    for (const accept of ["text/markdown", "text/markdown, text/html, */*", "text/markdown;q=1.0, text/x-markdown;q=0.9, text/html;q=0.7, */*;q=0.1", "text/plain, text/markdown;q=0.5"]) {
      expect(await leadsTo(page, accept), accept).toBe(copy);
    }
  });

  it.each(COPIES)("%s stays the page for a browser and for whoever does not name Markdown", async (page) => {
    for (const accept of [undefined, BROWSER, "*/*", "text/html", "text/plain", "text/x-markdown", "text/html, text/markdown;q=0", "text/markdown;q=0.0, */*"]) expect(await leadsTo(page, accept), accept).toBeNull();
  });

  it.each([...POSTS.map(({ slug }) => `/findings/${slug}`), ...CHAPTER_SLUGS.map((slug) => `/learn/${slug}`), GLOSSARY_PATH])("%s.md is the copy, whatever is asked for", async (page) => {
    for (const accept of [undefined, BROWSER, "text/markdown"]) expect(await leadsTo(`${page}.md`, accept)).toBe(`${page}/markdown`);
  });

  it("is told apart by every cache, and keeps what Next.js itself says of a page", async () => {
    const all = await (await config()).headers!();
    const vary = all.filter(({ headers }) => headers.some(({ key }) => key === "Vary"));
    expect(vary.map(({ source }) => source)).toEqual(["/", "/learn", "/learn/:slug([a-z0-9-]+)", "/findings/:slug([a-z0-9-]+)"]);
    for (const { headers } of vary) expect(headers[0].value.split(", ")).toEqual([RSC_HEADER, NEXT_ROUTER_STATE_TREE_HEADER, NEXT_ROUTER_PREFETCH_HEADER, NEXT_ROUTER_SEGMENT_PREFETCH_HEADER, "Accept"]);
  });
});

describe("the other addresses", () => {
  it.each(["/findings", "/findings/feed.xml", "/privacy", "/ask", "/llms.txt", "/llms-full.txt", "/learn.md"])("%s is the same for everyone", async (address) => {
    expect(await leadsTo(address, "text/markdown")).toBeNull();
  });
});
