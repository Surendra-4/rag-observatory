import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import library from "@/content/example/library.json";
import { COURSE } from "@/content/course";
import { POSTS } from "@/content/findings";
import { promptOf } from "@/components/learn/course/promptOf";
import { chapterName, chapterPath } from "@/lib/learn/addresses";
import { FACTS, alike, exampleQuestion, plainly, readSaid, say, type Block, type Chapter } from "@/lib/learn/course";
import { FOUR_CUTS, LEASE, SIZE } from "@/lib/learn/cutting";
import { GLOSSARY } from "@/lib/learn/glossary";
import { INDEXES } from "@/lib/learn/indexes";
import { COLUMNS, READ } from "@/lib/learn/reading";

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");

/** Every text of a block that a reader takes in at once: a number and the source it is from stand in the same one. */
function textsIn(block: Block): string[] {
  switch (block.type) {
    case "p": case "note": case "example": return [block.text];
    case "list": return [...block.items];
    case "ways": return block.ways.flatMap(({ text, costs }) => [text, costs ?? ""]);
    // A row of words is read as one: its name leads to the page that the rest of it is from.
    case "table": return [block.caption ?? "", ...(block.of === "words" ? block.rows.map((row) => row.join(" · ")) : [])];
    case "figure": return [block.caption];
    case "sum": return [block.costs, block.without, block.here];
    case "step": case "kinds": return [];
  }
}
const blocksOf = ({ sections }: Chapter) => sections.flatMap(({ blocks }) => blocks);
const textsOf = (chapter: Chapter) => [chapter.line, ...blocksOf(chapter).flatMap(textsIn), ...chapter.leavesOut, chapter.build ?? "", chapter.evaluate ?? "", chapter.measured.not, "text" in chapter.tryIt ? chapter.tryIt.text : ""].filter(Boolean);
const TEXTS = COURSE.flatMap((chapter) => textsOf(chapter).map((text) => ({ slug: chapter.slug, text })));

/** The pages of others that a chapter may point to. Each was read for what is said of it. A new one is added here by whoever has read it. */
const SOURCES = [
  "https://arxiv.org/abs/2005.11401", "https://arxiv.org/abs/2312.05934", "https://arxiv.org/abs/2407.16833", "https://arxiv.org/html/2401.05856",
  "https://docs.langchain.com/oss/python/langchain/retrieval", "https://docs.langchain.com/oss/python/integrations/splitters",
  "https://arxiv.org/abs/2505.21700", "https://arxiv.org/abs/2410.13070", "https://www.trychroma.com/research/evaluating-chunking",
  "https://developers.llamaindex.ai/python/framework/module_guides/loading/node_parsers/modules/", "https://developers.llamaindex.ai/python/examples/retrievers/auto_merging_retriever/",
  "https://developers.llamaindex.ai/python/examples/node_postprocessor/metadatareplacementdemo/", "https://www.anthropic.com/news/contextual-retrieval",
  "https://arxiv.org/abs/2409.04701", "https://arxiv.org/abs/2312.06648", "https://arxiv.org/abs/2401.18059",
  "http://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf", "https://arxiv.org/abs/2210.11934",
  "https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion", "https://qdrant.tech/documentation/concepts/hybrid-queries/",
  // Reading files
  "https://pypdf.readthedocs.io/en/stable/user/extract-text.html", "https://docling-project.github.io/docling/", "https://docs.unstructured.io/open-source/core-functionality/partitioning",
  "https://tesseract-ocr.github.io/tessdoc/ImproveQuality.html", "https://unicode.org/reports/tr15/", "https://presidio.dataprivacystack.org/", "https://ekzhu.com/datasketch/lsh.html",
  "https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/", "https://debezium.io/documentation/reference/stable/index.html",
  // Embeddings
  "https://arxiv.org/abs/2508.21038", "https://arxiv.org/abs/2210.07316", "https://huggingface.co/blog/rteb", "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2",
  "https://huggingface.co/BAAI/bge-small-en-v1.5", "https://developers.openai.com/api/docs/guides/embeddings", "https://arxiv.org/abs/2205.13147", "https://huggingface.co/blog/embedding-quantization",
  "https://arxiv.org/abs/2402.03216", "https://arxiv.org/abs/2107.05720", "https://arxiv.org/abs/2004.12832", "https://sbert.net/docs/sentence_transformer/loss_overview.html",
  "https://qdrant.tech/documentation/tutorials-operations/embedding-model-migration/",
  // Vector indexes and databases
  "https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index", "https://arxiv.org/abs/1908.10396", "https://github.com/microsoft/DiskANN", "https://arxiv.org/abs/2405.12497",
  "https://qdrant.tech/articles/vector-search-filtering/", "https://arxiv.org/abs/2403.04871", "https://github.com/pgvector/pgvector", "https://docs.trychroma.com/docs/overview/introduction",
  "https://docs.weaviate.io/weaviate/concepts/search/hybrid-search", "https://milvus.io/docs/index.md", "https://docs.pinecone.io/guides/search/hybrid-search",
  "https://docs.lancedb.com/search/hybrid-search", "https://docs.vespa.ai/en/learn/overview.html",
  // What gets sent
  "https://arxiv.org/abs/1901.04085", "https://arxiv.org/abs/2304.09542", "https://developers.llamaindex.ai/python/framework/module_guides/querying/node_postprocessors/node_postprocessors/",
  "https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf", "https://arxiv.org/abs/2307.03172", "https://arxiv.org/abs/2310.04408", "https://arxiv.org/abs/2310.06839",
  // The answer
  "https://docs.langchain.com/oss/python/langchain/rag", "https://platform.claude.com/docs/en/build-with-claude/citations", "https://arxiv.org/abs/2305.14627", "https://arxiv.org/abs/2411.06037",
  "https://console.groq.com/docs/structured-outputs", "https://huggingface.co/cross-encoder/nli-deberta-v3-xsmall", "https://huggingface.co/vectara/hallucination_evaluation_model",
  // Beyond the straight line
  "https://arxiv.org/abs/2404.16130", "https://github.com/microsoft/graphrag", "https://arxiv.org/abs/2410.05779", "https://arxiv.org/abs/2405.14831",
  "https://www.microsoft.com/en-us/research/blog/lazygraphrag-setting-a-new-standard-for-quality-and-cost/", "https://arxiv.org/abs/2502.11371", "https://arxiv.org/abs/2401.15391", "https://arxiv.org/abs/2212.10509",
  "https://arxiv.org/abs/2210.03629", "https://arxiv.org/abs/2401.15884", "https://arxiv.org/abs/2310.11511", "https://bird-bench.github.io/", "https://arxiv.org/abs/2407.01449",
  "https://docs.langchain.com/oss/python/langchain/short-term-memory",
  // The question
  "https://arxiv.org/abs/2402.03367", "https://arxiv.org/abs/2212.10496", "https://arxiv.org/abs/2310.06117", "https://arxiv.org/abs/2210.03350", "https://arxiv.org/abs/2403.14403",
  // Measuring the search
  "https://docs.ragas.io/en/stable/references/evaluation_schema/", "https://github.com/beir-cellar/beir/wiki/Load-your-custom-dataset", "https://en.wikipedia.org/wiki/Discounted_cumulative_gain",
  "https://docs.ragas.io/en/stable/concepts/test_data_generation/rag/", "https://deepeval.com/docs/golden-synthesizer",
  "https://developers.llamaindex.ai/python/examples/evaluation/retrieval/retriever_eval/",
  // Measuring the answer
  "https://rajpurkar.github.io/SQuAD-explorer/", "https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/",
  "https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/factual_correctness/", "https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/answer_correctness/",
  "https://arxiv.org/abs/2306.05685", "https://docs.ragas.io/en/stable/howtos/applications/align-llm-as-judge/",
  "https://github.com/explodinggradients/ragas",
  "https://deepeval.com/docs/metrics-introduction", "https://www.trulens.org/getting_started/core_concepts/rag_triad/", "https://docs.langchain.com/langsmith/evaluate-rag-tutorial",
  "https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/nvidia_metrics/", "https://arxiv.org/abs/2311.09476", "https://docs.haystack.deepset.ai/docs/evaluation",
  "https://docs.ragas.io/en/stable/howtos/migrations/migrate_from_v03_to_v04/",
  // Running it for others
  "https://sre.google/sre-book/service-level-objectives/", "https://console.groq.com/docs/model/openai/gpt-oss-120b", "https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
  "https://github.com/zilliztech/GPTCache", "https://github.com/open-telemetry/semantic-conventions-genai", "https://learn.microsoft.com/en-us/azure/search/search-security-trimming-for-azure-search",
  "https://www.postgresql.org/docs/current/ddl-rowsecurity.html", "https://arxiv.org/abs/2302.12173", "https://genai.owasp.org/llmrisk/llm01-prompt-injection/", "https://arxiv.org/abs/2403.14720",
  "https://arxiv.org/abs/2402.07867", "https://arxiv.org/abs/2310.06816", "https://docs.haystack.deepset.ai/docs/serialization",
  "https://pypi.org/project/langchain-community/",
];

/** Numbers that an author has typed and that no source is named for, each with the reason why that is right. */
const TYPED: readonly [slug: string, words: string, why: string][] = [
  ["chunking", "start near 500 of them, which is 2,000 to 2,500 characters of English", "by the glossary's 1,000 characters for 200 to 250 tokens"],
  ["chunking", "into passages of up to 120 characters", "the size that the drawing is made with"],
  ["chunking", "at 1,000.", "a size that was tried, beside the number that was found for it"],
  ["chunking", "before you go past 1,000 characters", "what the finding on chunk size advises"],
  ["search", "at 0 not at all, at 1 in full", "the two ends of a setting"],
  ["search", "the minutes from 2024", "a question made up for the example"],
  ["reranking", "on this site’s server in December 2026", "the month of a test that has no results file"],
  ["reranking", "a weight of 0.7 for the fit: 0.7 times the first number, less 0.3 times the second", "a sum made up to show how it is done"],
  ["reranking", "1 · 2 · 3 · 4 · 5", "places in a ranking, made up to show an order"],
  ["reranking", "1 · 3 · 5 · 4 · 2", "places in a ranking, made up to show an order"],
  ["reranking", "2 · 5 · 1 · 4 · 3", "places in a ranking, made up to show an order"],
  ["answers", "At 0 the model picks", "the lower end of a setting"],
  ["answers", "on this site’s server in December 2026", "the month of a test that has no results file"],
  ["ingestion", "“the rent is 900 euros” and “the rent is 950 euros”", "two lines made up for the example"],
  ["embeddings", "The number says how alike the two vectors are: 1 would be the same direction", "what the number means"],
  ["embeddings", "The test was made in December 2026", "the day of a test that has no results file"],
  ["vector-indexes", "in a test in December 2026", "the day of a test that has no results file"],
  ["vector-indexes", "on 25 December 2026", "the day the pages were read"],
  ["vector-indexes", "a graph with an M of 16", "the setting that the sum is worked out for"],
  ["retrieval-metrics", "1.96 times the root of 0.8 × 0.2", "the formula that the table is worked out by, with its share of 80%"],
  ["rag-evaluation", "on 25 December 2026", "the day the pages were read"],
  ["production-rag", "in a test in December 2026", "the day of a test that has no results file"],
];

describe("the texts of the course", () => {
  it("quote only what there is, and lead only to what there is", () => {
    for (const { slug, text } of TEXTS) expect(() => plainly(text), `${slug}: ${text}`).not.toThrow();
    const ways = TEXTS.flatMap(({ text }) => readSaid(text)).flatMap((said) => (said.type === "link" ? [said.href] : []));
    expect(ways.length).toBeGreaterThan(40);
    expect(ways.filter((href) => !href.startsWith("/")).filter((href) => !SOURCES.includes(href))).toEqual([]);
    const own = ["/#example", "/privacy", ...POSTS.map(({ slug }) => `/findings/${slug}`)];
    // A place in a chapter that an author typed is there, and in a chapter that is written.
    const places = COURSE.flatMap(({ slug, sections }) => [chapterPath(slug), ...sections.map(({ id }) => `${chapterPath(slug)}#${id}`)]);
    const typed = TEXTS.flatMap(({ text }) => [...text.matchAll(/\]\((\/learn[^)]*)\)/g)].map(([, to]) => to));
    expect(typed.length).toBeGreaterThan(2);
    expect(typed.filter((to) => !places.includes(to))).toEqual([]);
    expect(ways.filter((href) => href.startsWith("/") && !href.startsWith("/learn") && !own.includes(href))).toEqual([]);
    expect(SOURCES.filter((source) => !ways.includes(source))).toEqual([]);
  });

  /** Names with a digit in them. */
  const NAMES = /\b(?:2-step RAG|k1|BM25|int8|E5|all-MiniLM-L6-v2)\b/g;

  it("hold no number that somebody only typed: each is quoted from a file, or stands with its source, or is known here", () => {
    const bare = (text: string) => text.replace(/\{[^{}]*\}/g, "").replace(/\]\([^)]*\)/g, "]");
    const typed = TEXTS.filter(({ text }) => /\d/.test(bare(text).replace(NAMES, "")) && !/\]\(https?:/.test(text));
    const known = (slug: string, text: string) => TYPED.filter(([where, words]) => where === slug && text.includes(words));
    const left = typed.filter(({ slug, text }) => /\d/.test(known(slug, text).reduce((rest, [, words]) => rest.replace(words, ""), bare(text)).replace(NAMES, "")));
    expect(left).toEqual([]);
    expect(TYPED.filter(([slug, words]) => !TEXTS.some((one) => one.slug === slug && one.text.includes(words)))).toEqual([]);
  });

  it("take every number of a table from a results file, and name the finding it is from by its question", () => {
    const tables = COURSE.flatMap(blocksOf).flatMap((block) => (block.type === "table" && !block.of ? [block] : []));
    expect(tables.length).toBeGreaterThan(2);
    for (const { title, head, rows, caption } of tables) {
      for (const row of rows) {
        expect(row, title).toHaveLength(head.length);
        for (const cell of row.slice(1)) expect(cell, title).toMatch(/^(?:\{[a-z-]+\/[a-z0-9_]+:(?:share|count|ms|s|bytes)\}|none)$/);
      }
      const named = /\*([^*]+)\*/.exec(caption ?? "")?.[1];
      const findings = new Set(rows.flatMap((row) => row.slice(1).filter((cell) => cell !== "none").map((cell) => cell.slice(1, cell.indexOf("/")))));
      expect(findings.size, title).toBe(1);
      expect(POSTS.find(({ slug }) => findings.has(slug))!.title.startsWith(named!), `${title}: ${named}`).toBe(true);
    }
  });

  it("work out in a table of sums what a million of something takes from what one takes, as the caption says", () => {
    const sums = COURSE.flatMap(blocksOf).flatMap((block) => (block.type === "table" && block.of === "sums" && block.title.includes("million") ? [block] : []));
    expect(sums).toHaveLength(1);
    const [{ rows, caption }] = sums;
    expect(caption).toContain("Worked out and not measured.");
    const number = (text: string) => Number(text.replace(/[^\d.]/g, ""));
    for (const [name, one, million] of rows) expect(number(million), name).toBeCloseTo((number(one) * 1e6) / 1e9, million.includes("0.0") || million.includes("0.1") ? 2 : 1);
    expect(rows.map(([, one]) => number(one))).toEqual([384 * 4, 384, 384 / 8, 140]);
    expect(INDEXES.hnsw.trade.memory).toContain("about 140 bytes for each vector when M is 16");
  });

  it("work out what a second passage is worth from the two numbers beside it, by the weight in the caption", () => {
    const [{ rows, caption }] = COURSE.flatMap(blocksOf).flatMap((block) => (block.type === "table" && block.title === "Which passage comes second?" ? [block] : []));
    expect(caption).toMatch(/^Worked out with made-up numbers/);
    for (const [name, fits, like, worth] of rows) expect(Number(worth), name).toBeCloseTo(0.7 * Number(fits) - 0.3 * Number(like), 6);
    expect(Number(rows[1][3])).toBeGreaterThan(Number(rows[0][3])); // as it says: here the other one comes next
    expect(Number(rows[1][1])).toBeLessThan(Number(rows[0][1]));
  });

  it("name in a table of words a page for every row, or say that somebody made it up", () => {
    const tables = COURSE.flatMap(blocksOf).flatMap((block) => (block.type === "table" && block.of === "words" ? [block] : []));
    expect(tables.length).toBeGreaterThan(1);
    for (const { title, head, rows, caption } of tables) {
      for (const row of rows) expect(row, title).toHaveLength(head.length);
      if (!/^Made up/.test(caption!)) for (const [name] of rows) expect(name, title).toMatch(/^\[[^\]]+\]\(https:/);
    }
  });

  it("have no em dash and no exclamation mark, and speak for the site and not for one person", () => {
    const all = [...TEXTS.map(({ text }) => text), ...COURSE.flatMap(({ slug, term, head, sections }) => [chapterName(slug), term ?? "", head.title, head.description, ...sections.map(({ title }) => title)])];
    expect(all.filter((text) => /[—!]/.test(text.replace(/\]\([^)]*\)/g, "]")))).toEqual([]);
    expect(all.filter((text) => /\b(?:I|my|me|mine)\b/.test(text))).toEqual([]);
  });

  it("say in a search result what is in them, in the room there is, in the terms people search with", () => {
    for (const { slug, head: { title, description }, about } of COURSE) {
      expect(title.length, `${slug}: ${title}`).toBeLessThanOrEqual(50);
      expect(description.length, `${slug}: ${description.length}`).toBeGreaterThanOrEqual(130);
      expect(description.length, `${slug}: ${description.length}`).toBeLessThanOrEqual(160);
      expect(description).toMatch(/\.$/);
      expect(description, slug).toContain("RAG");
      expect(GLOSSARY).toHaveProperty(about);
    }
  });

  it("give each section an address of its own, which no place of the old page has", () => {
    for (const { slug, sections } of COURSE) {
      const ids = sections.map(({ id }) => id);
      expect(new Set([...ids, "try", "measured", "leaves-out"]).size, slug).toBe(ids.length + 3);
      expect(sections.length, slug).toBeGreaterThan(4);
    }
  });
});

describe("what a chapter tells of the example on the home page", () => {
  it("is so in its files: one search has the passage first and the other has it nowhere, for it shares no such word", () => {
    expect([say("example/food/meaning"), say("example/food/words")]).toEqual(["first", "nowhere"]);
    const { citations, steps } = exampleQuestion("food");
    const passage = library.passages.find(({ chunk_id }) => chunk_id === citations[0].chunk_id)!;
    expect(passage.text).not.toMatch(/\bfoods?\b/i);
    expect(passage.text).toMatch(/rations/);
    expect(steps.word_search.lists[0].passages).toHaveLength(10);
  });

  it("is so of the passage that both searches found: neither has it first, and the merge has", () => {
    expect(["words", "meaning", "merged"].map((search) => say(`example/voyager/${search}`))).toEqual(["third", "second", "first"]);
  });
});

describe("what a chapter tells of the second reading in the example", () => {
  it("is so in its files: the passage with the answer was too far down after the merge, and is sent only for that", () => {
    const { steps } = exampleQuestion("water");
    expect([say("example/water/merged"), say("example/water/reread")]).toEqual(["ninth", "third"]);
    expect([steps.second_reading.ran, steps.second_reading.kept]).toEqual([true, 3]);
  });
});

describe("what a chapter shows of the prompt", () => {
  it("is what the server puts together: its rules whole, every passage with its number, and the question", () => {
    const [rules, passages, asked] = promptOf();
    const code = readFileSync(path.resolve(__dirname, "../../../src/prompting.py"), "utf8");
    const whole = [...code.split("RULES = (")[1].split("\n)\n")[0].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(([, text]) => text).join("").replaceAll("\\n", "\n");
    expect(rules.lines.join("\n\n")).toBe(whole);
    expect(passages.lines.map((line) => line.slice(0, 4))).toEqual(["[1] ", "[2] ", "[3] "]);
    expect(asked.lines).toEqual([exampleQuestion("food").question]);
  });
});

describe("what a chapter tells of BM25", () => {
  it("goes by the settings that the server's word search runs with", () => {
    expect(readFileSync(path.resolve(__dirname, "../../../src/bm25_retriever.py"), "utf8")).toContain("index = bm25s.BM25()\n"); // as its library starts: k1 1.5, b 0.75
    expect([say("bm25/k1", "plain"), say("bm25/b", "plain")]).toEqual(["1.5", "0.75"]);
  });

  it("is what its formula gives for a passage of average length", () => {
    const counts = (times: number) => (times * 2.5) / (times + 1.5);
    expect(FACTS["bm25/twice"]).toBeCloseTo(counts(2) / counts(1));
    expect(FACTS["bm25/ten_times"]).toBeCloseTo(counts(10) / counts(1));
    expect(counts(1e9)).toBeCloseTo(FACTS["bm25/at_most"] as number);
    expect(["twice", "ten_times", "at_most"].map((name) => say(`bm25/${name}`, "times"))).toEqual(["1.4 times", "2.2 times", "2.5 times"]);
  });
});

describe("what a chapter tells of the server", () => {
  const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");

  it("is what its code does", () => {
    expect(server("loaders/sqlite_loader.py")).toContain("MAX_ROWS_PER_TABLE = 10_000");
    expect(say("site/rows_of_a_table", "count")).toBe("10,000");
    expect(server("config.py")).toMatch(/^class QueryExpansionSettings\(BaseModel\):[\s\S]*?^ {4}timeout_s: float = 10\.0$/m);
    expect(say("site/wait_for_wordings", "count")).toBe("10");
    expect(server("embedder.py")).toContain('if "e5" in name:\n        return "query: ", "passage: "');
    // What is brought to one form is only what a hash is made of. The text of a passage stays as it was read.
    expect(server("identity.py")).toContain("The output is *only* used as hash input.");
  });

  it("gives the numbers of a test without a results file with the month it was made in", () => {
    const quoting = TEXTS.filter(({ text }) => /\{(?:server|reader)\//.test(text));
    expect(quoting.length).toBeGreaterThan(1);
    for (const slug of new Set(quoting.map((one) => one.slug))) expect(TEXTS.some((one) => one.slug === slug && one.text.includes("December 2026") && /\btest\b/.test(one.text)), slug).toBe(true);
  });
});

describe("the other drawings", () => {
  it("the page in two columns is read whole both ways, and only one of them keeps its sentences", () => {
    const words = (text: string) => text.split(" ").sort();
    expect(words(READ[0].text)).toEqual(words(READ[1].text));
    expect(READ[1].text).toContain("Dogs may use the garden until noon.");
    expect(READ[0].text).not.toContain("Dogs may use the garden");
    expect(COLUMNS[0]).toHaveLength(COLUMNS[1].length);
  });

  it("the three passages stand in their order, and the one with the answer is most alike", () => {
    const { question, passages } = alike();
    expect(question).toContain("food");
    expect(passages.map(({ similarity }) => similarity)).toEqual([...passages.map(({ similarity }) => similarity)].sort((a, b) => b - a));
    expect(passages[0].quote).not.toMatch(/\bfoods?\b/i); // the text beside it says so
    expect([say("example/alike/first", "plain"), say("example/alike/last", "plain")]).toEqual([passages[0], passages[2]].map(({ similarity }) => String(similarity)));
  });
});

describe("the drawing of four ways to cut", () => {
  const ink = (text: string) => text.replace(/\s/g, "");
  const cut = (name: string) => FOUR_CUTS.find((one) => one.name === name)!.passages;

  it("loses nothing of the text, and makes no passage longer than its size", () => {
    for (const { name, passages } of FOUR_CUTS) {
      expect(ink(passages.join("")), name).toBe(ink(LEASE));
      expect(Math.max(...passages.map((passage) => passage.length)), name).toBeLessThanOrEqual(SIZE);
    }
  });

  it("shows what the text beside it says of each", () => {
    expect(cut("By length").slice(0, -1).filter((passage) => /[.!?]\s*$/.test(passage))).toEqual([]); // inside a sentence
    expect(cut("Whole sentences").every((passage) => passage.endsWith("."))).toBe(true);
    expect(cut("At the largest break").some((passage) => /\n(?:Pets|Term)$/.test(passage))).toBe(true); // a heading left behind
    expect(cut("By headings").map((passage) => passage.split("\n")[0])).toEqual(["Rent", "Pets", "Term"]);
  });
});

it("tells every term of the glossary that names a section of it, there", () => {
  const sections = COURSE.flatMap(({ slug, sections: all }) => all.map(({ id }) => `${slug}/${id}`));
  const told = Object.entries(GLOSSARY).flatMap(([id, entry]) => (entry.told ? [[id, entry.told]] : []));
  expect(told.length).toBeGreaterThan(30);
  expect(told.filter(([, place]) => !sections.includes(place))).toEqual([]);
  // The chapter calls it by one of the two names that the glossary has for it.
  const said = (slug: string) => JSON.stringify(COURSE.find((chapter) => chapter.slug === slug)).toLowerCase();
  expect(told.filter(([id, place]) => { const { name, term } = GLOSSARY[id as keyof typeof GLOSSARY]; return ![name, term, term.replace(/^.*\((.+)\)$/, "$1")].some((word) => said(place.split("/")[0]).includes(word.toLowerCase())); })).toEqual([]);
});

it("is not sent to the browser: no part that runs there reads a chapter", () => {
  const folder = "src/components/learn";
  const inBrowser = readdirSync(path.resolve(__dirname, "../..", folder), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file)).map((file) => [file, read(`${folder}/${file}`)] as const).filter(([, code]) => code.startsWith('"use client"'));
  expect(inBrowser.length).toBeGreaterThan(8);
  expect(inBrowser.filter(([, code]) => /from "@\/(?:content\/course|lib\/learn\/course)"/.test(code)).map(([file]) => file)).toEqual([]);
});
