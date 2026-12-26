import { LearnPage } from "@/components/learn/LearnPage";
import { LearnPlate } from "@/components/plates/LearnPlate";
import { JsonLd } from "@/components/seo/JsonLd";
import { passOn } from "@/lib/learn/addresses";
import { pageMeta } from "@/lib/seo/meta";
import { learnGraph } from "@/lib/seo/schema";

export const metadata = pageMeta({
  kind: "page",
  path: "/learn",
  title: "How retrieval-augmented generation (RAG) works",
  description: "Retrieval-augmented generation (RAG) in plain words, chapter by chapter: chunking, embeddings, hybrid search, reranking, vector indexes, and a glossary.",
  markdown: true,
});

export default function Page() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: passOn() }} />
      <LearnPage plate={<LearnPlate className="h-[12.5rem] w-auto" />} />
      <JsonLd graph={learnGraph(metadata)} />
    </>
  );
}
