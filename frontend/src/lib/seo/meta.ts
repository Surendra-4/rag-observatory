import type { Metadata } from "next";
import { HOME_PICTURE } from "@/lib/og/home";
import { SITE_DESCRIPTION, SITE_NAME, absolute } from "@/lib/site";

type Robots = Exclude<Metadata["robots"], string | null | undefined>;

/**
 * What a page is to a search engine. A "page" and an "article" are there to be found, and quoted at any length. A "room" is
 * not: a visitor finds only the way to sign in there. It stays open to crawlers (app/robots.ts), or they could not read
 * that it is to be left out.
 */
type Kind = "page" | "article" | "room";

const FOUND: Robots = { index: true, follow: true, "max-snippet": -1, "max-image-preview": "large", "max-video-preview": -1 };
const ROBOTS: Record<Kind, Robots> = { page: FOUND, article: FOUND, room: { index: false, follow: true } };

/** Where the new findings are announced to feed readers. */
const FEED = "/findings/feed.xml";

type Page<Title> = {
  kind: Kind;
  /** The name of the page. The layout puts the site's name behind it, unless it is `absolute`. */
  title: Title;
  /** What is on the page, in a sentence or two. A room can do without. */
  description?: string;
  /** Its one address, from "/": no query, no slash at the end. "./" for a page whose address is known only when it is asked for. */
  path: string;
  /** The day an article was written, as 2026-12-24. */
  published?: string;
  /** Whether the page is there as Markdown too, at its address with ".md" behind it (the home page: "/index.md"). */
  markdown?: boolean;
  /** Whether it is one of the pages that the feed is about. */
  feed?: boolean;
  /** The picture of a shared link, where the `opengraph-image` file of the page does not say it all. A room has no such file, and shows that of the home page. */
  picture?: { url: string; type: string; width: number; height: number; alt: string };
};

/**
 * The head of a page: its name, its one address, what a search engine may do with it and what a shared link says. Every
 * `page.tsx` exports what this gives (tests/unit/seo/pages.test.ts), so that none of them can forget a part. The picture
 * of a shared link is not here: it is the `opengraph-image` file in the folder of the page. One in a folder above does not
 * reach it, since a page with an `openGraph` of its own takes nothing over from there.
 */
export function pageMeta<const Title extends string | { absolute: string }>(
  { kind, title, description = SITE_DESCRIPTION, path, published, markdown, feed, picture = kind === "room" ? HOME_PICTURE : undefined }: Page<Title>,
): Metadata & { title: Title } {
  const url = path === "./" ? path : absolute(path);
  const shared = { title: (typeof title === "string" ? title : title.absolute) || SITE_NAME, description };
  const about = { ...shared, url, siteName: SITE_NAME, locale: "en_US", ...(picture && { images: [picture] }) };
  return {
    title,
    description,
    robots: ROBOTS[kind],
    alternates: {
      canonical: url,
      types: {
        ...(feed && { "application/atom+xml": [{ url: absolute(FEED), title: `Findings · ${SITE_NAME}` }] }),
        ...(markdown && { "text/markdown": path === "/" ? absolute("/index.md") : `${url}.md` }),
      },
    },
    openGraph: kind === "article" ? { ...about, type: "article", publishedTime: published } : { ...about, type: "website" },
    twitter: { ...shared, card: "summary_large_image" },
  };
}

const bing = process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION?.trim();

/** Proof for Google Search Console and Bing Webmaster Tools that the site is whose they are told it is. Not a line of it without the codes. */
export const VERIFICATION: Metadata["verification"] = {
  google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION?.trim(),
  ...(bing && { other: { "msvalidate.01": bing } }),
};
