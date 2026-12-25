import { feed } from "@/lib/seo/feed";

/** The Findings for whoever follows them in a feed reader. */
export const dynamic = "force-static";

export const GET = () => new Response(feed(), { headers: { "Content-Type": "application/atom+xml; charset=utf-8" } });
