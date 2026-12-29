import { PostList } from "@/components/findings/PostList";
import { AskForm } from "@/components/newsletter/AskForm";
import { FindingsPlate } from "@/components/plates/FindingsPlate";
import { JsonLd } from "@/components/seo/JsonLd";
import { PageHeader } from "@/components/ui/Page";
import { POSTS } from "@/content/findings";
import { pageMeta } from "@/lib/seo/meta";
import { findingsGraph } from "@/lib/seo/schema";

const ABOUT = "Questions about retrieval-augmented generation (RAG) that I answered with an experiment, each with its numbers and the script that made them.";

export const metadata = pageMeta({ kind: "page", path: "/findings", title: "RAG experiments with their numbers", description: "Experiments on one RAG pipeline: chunk size, top k, hybrid search, reranking, vector indexes and quantization, each with its numbers and the script behind them.", feed: true });

export default function Page() {
  return (
    <>
      <PageHeader title="Findings" description={ABOUT} plate={<FindingsPlate className="h-[13.75rem] w-auto" />} />
      <PostList posts={POSTS} />
      <AskForm className="mt-12" />
      <JsonLd graph={findingsGraph(POSTS, metadata)} />
    </>
  );
}
