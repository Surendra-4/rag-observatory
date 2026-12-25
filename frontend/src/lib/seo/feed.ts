/** The Findings as an Atom feed (RFC 4287), each post with its full text. */

import { POSTS } from "@/content/findings";
import type { Post } from "@/lib/findings/types";
import { MAKER, SITE_NAME, absolute } from "@/lib/site";
import { escaped, toHtml } from "./document";
import { answerOf, pathOf, titleOf } from "./markdown";
import { textOfPost } from "./postText";

export const FEED = "/findings/feed.xml";

/**
 * The name of a thing for good (RFC 4151). It holds the address the site had when the feed began, and must never change, not
 * even with the site's address: a reader would take every post for a new one.
 */
const idOf = (path: string): string => `tag:rag-observatory.vercel.app,2026-12-24:${path}`;

/** A post has a day and no hour. */
const at = (day: string): string => `${day}T00:00:00Z`;

const entry = (post: Post): string => `  <entry>
    <id>${idOf(pathOf(post))}</id>
    <title>${escaped(titleOf(post))}</title>
    <link rel="alternate" type="text/html" href="${escaped(absolute(pathOf(post)))}"/>
    <published>${at(post.date)}</published>
    <updated>${at(post.date)}</updated>
${post.topics.map((topic) => `    <category term="${escaped(topic)}"/>`).join("\n")}
    <summary>${escaped(answerOf(post))}</summary>
    <content type="html">${escaped(toHtml(textOfPost(post)))}</content>
  </entry>`;

export const feed = (posts: readonly Post[] = POSTS): string => `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <id>${idOf("/findings")}</id>
  <title>${escaped(`${SITE_NAME}: Findings`)}</title>
  <subtitle>Questions about retrieval, each answered with an experiment.</subtitle>
  <link rel="self" type="application/atom+xml" href="${escaped(absolute(FEED))}"/>
  <link rel="alternate" type="text/html" href="${escaped(absolute("/findings"))}"/>
  <updated>${at(posts.map(({ date }) => date).sort().at(-1)!)}</updated>
  <author><name>${escaped(MAKER.name)}</name><uri>${escaped(absolute(MAKER.page))}</uri></author>
${posts.map(entry).join("\n")}
</feed>
`;
