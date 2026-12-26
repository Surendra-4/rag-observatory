import { CHAPTER_SLUGS, type ChapterSlug } from "@/lib/learn/addresses";
import type { Chapter, WrittenChapter } from "@/lib/learn/course";
import { asSaid } from "@/lib/learn/rooms";
import { serverAsBuilt } from "@/lib/serverAsBuilt";
import { chapter as advancedRag } from "./advanced-rag";
import { chapter as answers } from "./answers";
import { chapter as chunking } from "./chunking";
import { chapter as embeddings } from "./embeddings";
import { chapter as ingestion } from "./ingestion";
import { chapter as productionRag } from "./production-rag";
import { chapter as queryRewriting } from "./query-rewriting";
import { chapter as ragEvaluation } from "./rag-evaluation";
import { chapter as reranking } from "./reranking";
import { chapter as retrievalMetrics } from "./retrieval-metrics";
import { chapter as search } from "./search";
import { chapter as vectorIndexes } from "./vector-indexes";
import { chapter as whatIsRag } from "./what-is-rag";

const WRITTEN: Readonly<Record<ChapterSlug, WrittenChapter>> = {
  "what-is-rag": whatIsRag, ingestion, chunking, embeddings, "vector-indexes": vectorIndexes, search, "query-rewriting": queryRewriting,
  reranking, answers, "retrieval-metrics": retrievalMetrics, "rag-evaluation": ragEvaluation, "advanced-rag": advancedRag, "production-rag": productionRag,
};

/**
 * The course as a site says it whose server has the rooms Build and Evaluate (`true`), or has none (`false`). A site that does not
 * know its server (`null`) says what holds without them, and keeps the two lines that the browser shows once the server has said
 * that it has them (`Closing.tsx`). Whatever is made of a chapter, its page, its Markdown copy and /llms-full.txt, is made of this.
 */
export function courseFor(rooms: boolean | null): readonly Chapter[] {
  return CHAPTER_SLUGS.map((slug) => {
    const { build, evaluate, ...chapter } = asSaid<Chapter>(WRITTEN[slug], rooms === true);
    return rooms === null ? { ...chapter, build, evaluate } : chapter;
  });
}

/**
 * The chapters of "How it works", in the order to read them. To add one: write it here, and give it its name, its place in the
 * order and what of /learn it takes over in `lib/learn/addresses.ts`. Its page, its Markdown copy, its picture, its place in the
 * sitemap and in /llms.txt follow from that. The terms it explains go into `lib/learn/glossary.ts`, with the section that tells them.
 */
export const COURSE: readonly Chapter[] = courseFor(serverAsBuilt()?.hasPipelines ?? null);
