import { dayInWords } from "@/lib/findings/posts";
import { firstSentence, plainText } from "@/lib/findings/text";
import type { Post } from "@/lib/findings/types";
import { SITE_NAME } from "@/lib/site";
import { SIZE, TYPE } from "./paper";

/** What the picture of a post shows, for whoever cannot see it. */
export function postInWords({ title, answer, date, results: { facts } }: Post): string {
  const question = plainText(title, facts);
  return `${question}${/[.?!]$/.test(question) ? "" : "."} ${plainText(firstSentence(answer), facts)} Findings, ${SITE_NAME}, ${dayInWords(date)}.`;
}

/**
 * The picture of a post for `openGraph.images` of its page, which X takes as well. A picture file can give one alt text for
 * all posts only: with `generateImageMetadata` each has its own, but then Next.js 16 draws them on request and not in the build.
 */
export const pictureOf = (post: Post) => ({ url: `/findings/${post.slug}/opengraph-image`, type: TYPE, ...SIZE, alt: postInWords(post) });
