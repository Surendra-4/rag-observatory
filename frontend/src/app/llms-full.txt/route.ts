import { asText, llmsFull } from "@/lib/seo/markdown";

/** The public text of the site in one file. */
export const dynamic = "force-static";

export const GET = () => asText(llmsFull());
