import { LearnPage } from "@/components/learn/LearnPage";
import { LearnPlate } from "@/components/plates/LearnPlate";
import { JsonLd } from "@/components/seo/JsonLd";
import { pageMeta } from "@/lib/seo/meta";
import { learnGraph } from "@/lib/seo/schema";

export const metadata = pageMeta({
  kind: "page",
  path: "/learn",
  title: "How retrieval-augmented generation (RAG) works",
  description: "Retrieval-augmented generation (RAG) in plain words, step by step: chunking, embeddings, hybrid search, reranking, the kinds of vector index, and a glossary.",
  markdown: true,
});

export default function Page() {
  return <><LearnPage plate={<LearnPlate className="h-[12.5rem] w-auto" />} /><JsonLd graph={learnGraph(metadata)} /></>;
}
