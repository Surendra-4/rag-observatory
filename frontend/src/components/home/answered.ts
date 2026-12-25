import type { RetrievalResult } from "@/lib/api";
import type { ExampleDocument, ExampleQuestion } from "@/lib/example/types";
import { sentencesWith } from "./quote";

/** A question of the example with its answer and its steps. */
export type Answered = Omit<ExampleQuestion, "vector_b64">;

/** All five. The page itself brings only the first; the others are in a file of their own, so that nobody waits for them. */
export async function allAnswered(): Promise<readonly Answered[]> {
  const { default: file } = await import("@/content/example/questions.json");
  return file as unknown as ExampleQuestion[];
}

/** A passage of the example under the title of its file, as all of the page names it: "From the Earth to the Moon.txt". The ending stays, because it says what kind of file it is. */
export function titled<P extends { doc_id: string | null; document_name: string | null }>(passage: P, documents: readonly ExampleDocument[]): P {
  const title = documents.find(({ doc_id }) => doc_id === passage.doc_id)?.title;
  return title ? { ...passage, document_name: `${title}${/\.\w+$/.exec(passage.document_name ?? "")?.[0] ?? ""}` } : passage;
}

/** The same for every passage of the steps, so that each step names a file as the card does. */
export function withTitles(asked: Answered, documents: readonly ExampleDocument[]): Answered {
  const passages = Object.fromEntries(Object.entries(asked.steps.passages).map(([id, passage]) => [id, titled(passage, documents)]));
  return { ...asked, steps: { ...asked.steps, passages } };
}

/** The passages that were sent on, as the product's cards take them. */
export function sourcesOf({ steps }: Answered): RetrievalResult[] {
  const { passages, sent_on, merge, second_reading, meaning_search, word_search } = steps;
  return sent_on.passages.map(({ chunk_id }) => {
    const merged = merge.passages.find((passage) => passage.chunk_id === chunk_id);
    const score = merged?.score ?? 0;
    return {
      ...passages[chunk_id], chunk_id, hybrid_score: score, rrf_score: score, metadata: {},
      vector_rank: merged?.ranks[meaning_search.lists[0].label], bm25_rank: merged?.ranks[word_search.lists[0].label],
      rerank_score: second_reading.passages.find((passage) => passage.chunk_id === chunk_id)?.score,
    };
  });
}

/**
 * The sentences the answer rests on, whole. The product's cards mark the sentence whose words come closest to what
 * they are given: with these, that is the sentence itself.
 */
export const restsOn = ({ citations, steps }: Answered): string =>
  citations.map(({ chunk_id, quote }) => sentencesWith(quote, steps.passages[chunk_id].text)).join(" ");
