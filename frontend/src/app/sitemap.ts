import type { MetadataRoute } from "next";
import { TO_READ } from "@/components/layout/rooms";
import { POSTS } from "@/content/findings";
import { CHAPTER_SLUGS, GLOSSARY_PATH, chapterPath } from "@/lib/learn/addresses";
import { absolute } from "@/lib/site";
import { SUPPORT, waysToGive } from "@/lib/support";

// Written when the site is built, also in a static export.
export const dynamic = "force-static";

/**
 * Every page that is there to be found, and no other: tests/unit/seo/pages.test.ts holds it against what the pages say of
 * themselves. A date stands only where the content has one. The list of findings is as new as its newest post.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const changed: Record<string, string | undefined> = { "/findings": POSTS[0]?.date };
  return [
    ...["/", ...TO_READ.map(({ href }) => href), "/about", ...(waysToGive() ? [SUPPORT] : []), "/privacy"].map((path) => ({ url: absolute(path), lastModified: changed[path] })),
    ...[...CHAPTER_SLUGS.map(chapterPath), GLOSSARY_PATH].map((path) => ({ url: absolute(path) })),
    ...POSTS.map(({ slug, date }) => ({ url: absolute(`/findings/${slug}`), lastModified: date })),
  ];
}
