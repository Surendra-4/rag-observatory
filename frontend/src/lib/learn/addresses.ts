/**
 * Where each part of the course is. "How it works" was one long page, and links into it end in "#" and a place: "#step-cut",
 * "#bm25". Its parts move into chapters with addresses of their own, and its terms are in the glossary. This is the one list of
 * what has moved, and `learnHref` (`terms.ts`) the one way to make a link: it leads to the page that has the place now, or to
 * /learn for one that is there still. An old link to a place that has moved is passed on in the browser, since a server never
 * sees what follows the "#".
 *
 * It goes to the browser with every page that has a term on it, so it holds names and nothing more. What a chapter says is in
 * `src/content/course`.
 */

import { GLOSSARY } from "./glossary";

const CHAPTERS = {
  "what-is-rag": { name: "What RAG is, and when to use it", holds: ["experiment-answer-to-source"] },
  ingestion: { name: "Reading files", holds: ["step-read"] },
  chunking: { name: "Cutting into passages", holds: ["step-cut", "experiment-first-file"] },
  embeddings: { name: "Texts as numbers", holds: ["step-embed"] },
  "vector-indexes": {
    name: "Vector indexes and databases",
    holds: [
      "step-store", "indexes",
      "index-flat", "index-ivf", "index-trees", "index-imi", "index-ivfhnsw", "index-hnsw", "index-sq", "index-pq", "index-opq", "index-lsh", "index-ivfpq", "index-hnswpq", "index-opqivfpq", "index-custom",
      "setting-nlist", "setting-nprobe", "setting-n_trees", "setting-leaf_size", "setting-search_k", "setting-imi_bits", "setting-quantizer_M", "setting-quantizer_efSearch", "setting-M",
      "setting-efConstruction", "setting-efSearch", "setting-sq_bits", "setting-rerank", "setting-m", "setting-nbits", "setting-opq_iters", "setting-lsh_bits", "setting-pca_d",
      "experiment-first-index", "experiment-one-setting", "experiment-two-indexes",
    ],
  },
  search: {
    name: "Searching: words, meaning, both",
    holds: ["step-question", "step-question_vector", "step-meaning_search", "step-word_search", "step-merge", "step-sent_on", "experiment-two-wordings"],
  },
  "query-rewriting": { name: "The question: rewriting and routing", holds: ["step-restated", "step-reworded"] },
  reranking: { name: "What gets sent: reranking and choosing", holds: ["step-second_reading"] },
  answers: { name: "The answer: prompt, citations, honesty", holds: ["step-prompt", "step-answer"] },
  "retrieval-metrics": { name: "Measuring the search", holds: [] },
  "rag-evaluation": { name: "Measuring the answer", holds: [] },
  "advanced-rag": { name: "Beyond the straight line", holds: [] },
  "production-rag": { name: "Running it for others", holds: [] },
} as const satisfies Record<string, { name: string; holds: readonly string[] }>;

/** The chapters that are written, by the last part of their address. One that is not written is in no list and has no link. */
export type ChapterSlug = keyof typeof CHAPTERS;

/** In the order to read them. */
export const CHAPTER_SLUGS = Object.keys(CHAPTERS) as ChapterSlug[];

export const chapterPath = (slug: ChapterSlug): string => `/learn/${slug}`;
export const chapterName = (slug: ChapterSlug): string => CHAPTERS[slug].name;
/** The places of the old page that are in a chapter now, by what followed the "#". */
export const placesIn = (slug: ChapterSlug): readonly string[] => CHAPTERS[slug].holds;

/** The chapter that a place of the old page has moved to, or none if it is on /learn still or in the glossary. */
export const chapterWith = (place: string): ChapterSlug | undefined => CHAPTER_SLUGS.find((slug) => placesIn(slug).includes(place));

/** The page of all terms. Each has its bare id there, as it had on the old page: "bm25". */
export const GLOSSARY_PATH = "/learn/glossary";
const inGlossary = (place: string): boolean => place === "glossary" || Object.hasOwn(GLOSSARY, place);

/** The page that has a place of the old page now, or none if it is on /learn still. */
export function pageWith(place: string): string | undefined {
  const slug = chapterWith(place);
  return slug ? chapterPath(slug) : inGlossary(place) ? GLOSSARY_PATH : undefined;
}

/** The address of a place of the course, from any page. */
export const placeHref = (place: string): string => `${pageWith(place) ?? "/learn"}#${place}`;

/**
 * Passes an old link on before /learn is drawn. It stands in the page as it is, so it does not wait for the other scripts.
 * Whoever runs no scripts finds the way on at the same place of the page.
 */
export const passOn = (): string => {
  const chapters = Object.fromEntries(CHAPTER_SLUGS.flatMap((slug) => placesIn(slug).map((place) => [place, chapterPath(slug)])));
  const terms = ["glossary", ...Object.keys(GLOSSARY)].join(" ");
  return `(function(){var to=${JSON.stringify(chapters)},at=location.hash.slice(1),on=Object.prototype.hasOwnProperty.call(to,at)?to[at]:at&&${JSON.stringify(` ${terms} `)}.indexOf(" "+at+" ")>=0?"${GLOSSARY_PATH}":"";if(on)location.replace(on+"#"+at)})()`;
};
