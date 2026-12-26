import { asMarkdown, llms } from "@/lib/seo/markdown";

/** The home page for whoever asks it for Markdown (`next.config.ts`): what the site is, and where its texts are. */
export const dynamic = "force-static";

export const GET = () => asMarkdown(llms(), "/");
