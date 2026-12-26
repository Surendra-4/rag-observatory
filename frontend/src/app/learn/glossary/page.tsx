import { GlossaryPage } from "@/components/learn/GlossaryPage";
import { everyPlace } from "@/components/learn/places";
import { JsonLd } from "@/components/seo/JsonLd";
import { GLOSSARY_PATH } from "@/lib/learn/addresses";
import { GLOSSARY } from "@/lib/learn/glossary";
import { pageMeta } from "@/lib/seo/meta";
import { glossaryGraph } from "@/lib/seo/schema";

const terms = Object.keys(GLOSSARY).length;

export const metadata = pageMeta({
  kind: "page",
  path: GLOSSARY_PATH,
  title: `RAG glossary: ${terms} terms in plain words`,
  description: `Chunk, embedding, BM25, RRF, reranker, top k, HNSW, nprobe, recall: ${terms} terms of retrieval-augmented generation (RAG), each explained in a sentence or two.`,
  markdown: true,
});

export default function Page() {
  return <><GlossaryPage places={everyPlace()} /><JsonLd graph={glossaryGraph(metadata)} /></>;
}
