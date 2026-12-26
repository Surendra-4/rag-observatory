import { GLOSSARY_PATH } from "@/lib/learn/addresses";
import { asMarkdown, glossaryCopy } from "@/lib/seo/markdown";

/** The glossary as Markdown. Its address is /learn/glossary.md, which `next.config.ts` leads here as it does for a chapter. */
export const dynamic = "force-static";

export const GET = () => asMarkdown(glossaryCopy(), GLOSSARY_PATH);
