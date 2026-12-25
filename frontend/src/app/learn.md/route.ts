import { asMarkdown, guideCopy } from "@/lib/seo/markdown";

/** The guide "How it works" as Markdown. */
export const dynamic = "force-static";

export const GET = () => asMarkdown(guideCopy(), "/learn");
