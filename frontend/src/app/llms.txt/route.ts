import { asText, llms } from "@/lib/seo/markdown";

/** What the site is and where its texts are, for programs that read them: https://llmstxt.org */
export const dynamic = "force-static";

export const GET = () => asText(llms());
