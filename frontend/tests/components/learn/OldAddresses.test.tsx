import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChapterPage } from "@/components/learn/course/ChapterPage";
import { GlossaryPage } from "@/components/learn/GlossaryPage";
import { LearnPage } from "@/components/learn/LearnPage";
import { everyPlace } from "@/components/learn/places";
import { COURSE } from "@/content/course";
import { CHAPTER_SLUGS, GLOSSARY_PATH, chapterPath, pageWith, passOn, placesIn } from "@/lib/learn/addresses";
import { GLOSSARY } from "@/lib/learn/glossary";
import { learnHref } from "@/lib/learn/terms";
import { NOWHERE, READERS, clearTheStage, goBy, openAt, setTheStage } from "./stage";

vi.mock("next/link", () => import("./RouterLink"));
vi.mock("@/lib/auth/AuthContext", () => ({ useAuth: () => READERS.someone }));
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // two tests make the whole of /learn. However slow the machine is, only a hang takes this long

/**
 * Every place that "How it works" had when it was one page, as the server sent it on 25 December 2026. Links to them are in
 * posts, in the rooms, in what others have saved and written. None of them may ever lead nowhere, so this list only grows.
 */
const PLACES = `
  file step-read step-cut step-embed step-store
  question step-question step-restated step-reworded step-question_vector step-meaning_search step-word_search step-merge step-second_reading step-sent_on step-prompt step-answer
  indexes index-flat index-ivf index-trees index-imi index-ivfhnsw index-hnsw index-sq index-pq index-opq index-lsh index-ivfpq index-hnswpq index-opqivfpq index-custom
  setting-nlist setting-nprobe setting-n_trees setting-leaf_size setting-search_k setting-imi_bits setting-quantizer_M setting-quantizer_efSearch setting-M setting-efConstruction
  setting-efSearch setting-sq_bits setting-rerank setting-m setting-nbits setting-opq_iters setting-lsh_bits setting-pca_d
  experiments experiment-first-file experiment-answer-to-source experiment-two-wordings experiment-first-index experiment-one-setting experiment-two-indexes
  glossary rag loader ocr chunk chunking chunk-size overlap indexing embedding embedding-model vector dimension normalized vector-store token query hybrid-search bm25 stemming
  stop-words vector-search cosine-similarity candidates rrf rrf-k reranker top-k query-rewriting query-expansion multi-query hyde cache chat-model prompt generation citation
  hallucination temperature max-tokens stream reasoning-effort include-usage fallbacks vector-index nearest-neighbors ground-truth ann flat ivf trees imi ivfhnsw hnsw sq pq opq
  lsh ivfpq hnswpq opqivfpq custom cell centroid k-means leaf hyperplane layer quantization codebook code adc pca residual training nlist nprobe M efConstruction efSearch m nbits
  rerank n_trees leaf_size search_k imi_bits quantizer_M quantizer_efSearch sq_bits opq_iters lsh_bits pca_d seed map faiss factory-string benchmark recall ndcg mrr time p95
  questionsPerSecond build size compared synthetic
`.trim().split(/\s+/);

/** The pages as the server sends them, by their addresses. */
const served = new Map<string, HTMLElement>();
const send = (path: string, page: React.ReactElement) => {
  const place = document.createElement("div");
  place.innerHTML = renderToString(page);
  served.set(path, place);
};
const placeAt = (address: string): Element | null => {
  const [path, id] = address.split("#");
  return served.get(path)?.querySelector(`[id="${id}"]`) ?? null;
};

// Drawn once, while the file is read: how long that takes on a busy machine is no test's matter.
send("/learn", <LearnPage />);
send(GLOSSARY_PATH, <GlossaryPage places={everyPlace()} />);
for (const chapter of COURSE) send(chapterPath(chapter.slug), <ChapterPage chapter={chapter} />);

beforeEach(() => { setTheStage(); });
afterEach(clearTheStage);

describe("the places of the old page", () => {
  it("are 165, and hold every term there was", () => {
    expect(new Set(PLACES).size).toBe(PLACES.length);
    expect(PLACES).toHaveLength(165);
    expect(PLACES.filter((place) => place in GLOSSARY)).toHaveLength(107);
  });

  it("are each on the page that a link made today leads to", () => {
    expect(PLACES.filter((place) => !placeAt(learnHref(place)))).toEqual([]);
  });

  it("are still on /learn too, or lead on from there for whoever runs no scripts", () => {
    for (const place of PLACES) {
      const here = placeAt(`/learn#${place}`);
      expect(here, place).not.toBeNull();
      if (pageWith(place)) expect(here!.querySelector(`a[href="${learnHref(place)}"]`), place).not.toBeNull();
    }
  });

  it("have the terms in the glossary, and no other place there", () => {
    expect(PLACES.filter((place) => pageWith(place) === GLOSSARY_PATH)).toEqual(PLACES.filter((place) => place === "glossary" || place in GLOSSARY));
  });

  it("have moved only from that list, each into one chapter", () => {
    const moved = CHAPTER_SLUGS.flatMap(placesIn);
    expect(moved.filter((place) => !PLACES.includes(place))).toEqual([]);
    expect(new Set(moved).size).toBe(moved.length);
  });
});

describe("an old link", () => {
  /** What runs in the page before it is drawn, with an address of its own to look at. */
  const passedOn = (hash: string): string | null => {
    let to: string | null = null;
    new Function("location", passOn())({ hash, replace: (address: string) => { to = address; } });
    return to;
  };

  it("is passed on at once to where its place is now, and only if that is another page", () => {
    for (const place of PLACES) expect(passedOn(`#${place}`), place).toBe(pageWith(place) ? learnHref(place) : null);
    for (const other of ["", "#", "#no-such-place", "#toString", "#__proto__", "#kinds", "#terms", "#chapters"]) expect(passedOn(other), other).toBeNull();
  });

  it("is passed on as well when it is typed on the page that is up", async () => {
    const replace = vi.spyOn(window.location, "replace").mockImplementation(() => {});
    await openAt("/learn");
    goBy("typing", "#file");
    expect(replace).not.toHaveBeenCalled();
    goBy("typing", "#step-merge");
    goBy("typing", "#bm25");
    expect(replace.mock.calls).toEqual([["/learn/search#step-merge"], ["/learn/glossary#bm25"]]);
  });

  it("goes nowhere when the page is opened at its top", async () => {
    const replace = vi.spyOn(window.location, "replace").mockImplementation(() => {});
    await openAt("/learn");
    expect(NOWHERE.id).toBe("");
    expect(replace).not.toHaveBeenCalled();
  });
});
