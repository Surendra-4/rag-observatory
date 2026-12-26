import { CHAPTER_SLUGS, type ChapterSlug } from "@/lib/learn/addresses";
import type { Chapter } from "@/lib/learn/course";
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

const WRITTEN: Readonly<Record<ChapterSlug, Chapter>> = {
  "what-is-rag": whatIsRag, ingestion, chunking, embeddings, "vector-indexes": vectorIndexes, search, "query-rewriting": queryRewriting,
  reranking, answers, "retrieval-metrics": retrievalMetrics, "rag-evaluation": ragEvaluation, "advanced-rag": advancedRag, "production-rag": productionRag,
};

/**
 * The chapters of "How it works", in the order to read them. To add one: write it here, and give it its name, its place in the
 * order and what of /learn it takes over in `lib/learn/addresses.ts`. Its page, its Markdown copy, its picture, its place in the
 * sitemap and in /llms.txt follow from that. The terms it explains go into `lib/learn/glossary.ts`, with the section that tells them.
 */
export const COURSE: readonly Chapter[] = CHAPTER_SLUGS.map((slug) => WRITTEN[slug]);
