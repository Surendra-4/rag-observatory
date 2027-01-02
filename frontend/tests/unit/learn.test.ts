import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { linesOf } from "@/components/ask/steps/making";
import type { Answered } from "@/components/home/answered";
import type { NotRun } from "@/lib/api/steps";
import library from "@/content/example/library.json";
import questions from "@/content/example/questions.json";
import { summarizeTimes } from "@/lib/lab/metrics";
import { STATIONS } from "@/lib/lab/compose";
import { composedFor, EVERY_RECIPE, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind, Vectors } from "@/lib/lab/types";
import { normalizeRows, rng } from "@/lib/lab/vectors";
import { DEFAULTS, REWORDING_DEFAULTS } from "@/lib/learn/defaults";
import { EXAMPLE_ANSWER_LOOK, EXAMPLE_LIBRARY_NOTE, EXAMPLE_NOT_RUN, EXAMPLE_WHAT, exampleLines } from "@/lib/learn/example";
import { GLOSSARY, GLOSSARY_GROUPS, GLOSSARY_LIMITS, RRF_SHARE, type GlossaryId } from "@/lib/learn/glossary";
import { GUIDE_LIMITS, LAB_GUIDE } from "@/lib/learn/guide";
import {
  ASPECTS,
  FAMILY_LIMITS,
  FAMILY_WORDS,
  INDEXES,
  INDEX_LIMITS,
  LAB_TEXT_LIMITS,
  MEASURES,
  MEASURE_LIMITS,
  NOTE_LIMITS,
  PASSAGES_AS_QUESTIONS,
  SETTINGS,
  SETTING_LIMITS,
  SMALL_LIBRARY_NOTE,
  mapShows,
  settingText,
  type MeasureKey,
} from "@/lib/learn/indexes";
import { MEASURED } from "@/lib/learn/measured";
import {
  CHECK_WORDS, FAISS_WORDS, OWN_LIMITS, OWN_WORDS, PART_WORDS, SEARCH_WORDS, STATION_LIMITS, STATION_WORDS, whatPartDoes,
} from "@/lib/learn/parts";
import { ANSWER_STEPS, FILE_STEPS, NOT_RUN, STEPS, STEP_LIMITS, TIMINGS_WITHHELD, TWO_HALVES } from "@/lib/learn/steps";
import { termOf } from "@/lib/learn/terms";
import { calledNowhere, codeIn, namedIn } from "../setup/appCode";

/** The words everyone uses: plain name, usual term. */
const SHARED_WORDS = [
  ["Passage", "chunk"],
  ["Read the file", "loader"],
  ["Cut into passages", "chunking"],
  ["Turn into vectors", "embedding"],
  ["Word search", "BM25"],
  ["Meaning search", "vector search"],
  ["Merge", "Reciprocal Rank Fusion (RRF)"],
  ["Second reading", "reranker (cross-encoder)"],
  ["The prompt", "prompt"],
  ["Answer", "generation"],
  ["Exact scan", "Flat"],
  ["Clusters", "IVF"],
  ["Graph", "HNSW"],
  ["Compressed", "PQ"],
  ["Clusters + compressed", "IVF-PQ"],
  ["Recall", "recall@k"],
] as const;

const KINDS: IndexKind[] = EVERY_RECIPE.map(({ kind }) => kind);
/** Every setting the lab has a slider for. The stations of "Your own" are choices, with texts of their own. */
const SETTING_KEYS = [...new Set(EVERY_RECIPE.flatMap(({ params }) => params.filter(({ choices }) => !choices).map(({ key }) => key)))];
const MEASURE_KEYS: MeasureKey[] = ["recall", "time", "questionsPerSecond", "build", "size", "compared"];

type Source = {
  entries: Readonly<Record<string, object>> | readonly object[];
  limits: Readonly<Record<string, number>>;
  /** Fields that name something else and are not shown as they are. */
  notText: string[];
};

const SOURCES: Record<string, Source> = {
  step: { entries: STEPS, limits: STEP_LIMITS, notText: ["term", "words"] },
  index: { entries: INDEXES, limits: INDEX_LIMITS, notText: [] },
  family: { entries: FAMILY_WORDS, limits: FAMILY_LIMITS, notText: [] },
  setting: { entries: SETTINGS, limits: SETTING_LIMITS, notText: [] },
  station: { entries: STATION_WORDS, limits: STATION_LIMITS, notText: [] },
  measure: { entries: MEASURES, limits: MEASURE_LIMITS, notText: [] },
  note: { entries: [SMALL_LIBRARY_NOTE], limits: NOTE_LIMITS, notText: [] },
  glossary: { entries: GLOSSARY, limits: GLOSSARY_LIMITS, notText: ["group", "told"] },
  experiment: { entries: LAB_GUIDE, limits: GUIDE_LIMITS, notText: ["id", "room"] },
};

/** Every field of every entry, but for those that are not text. */
const FIELDS = Object.entries(SOURCES).flatMap(([source, { entries, limits, notText }]) =>
  Object.entries(entries).flatMap(([id, entry]) =>
    Object.entries(entry)
      .filter(([field]) => !notText.includes(field))
      .map(([field, value]) => ({ where: `${source} ${id}.${field}`, value: value as unknown, limit: limits[field] as number | undefined })),
  ),
);

/** Every text inside a value, however deep. */
function inside(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(inside) : [];
}

const TEXTS = [
  ...FIELDS.flatMap(({ where, value, limit = 0 }) => inside(value).map((text) => ({ where, text, limit }))),
  ...Object.entries(NOT_RUN).map(([reason, text]) => ({ where: `not run ${reason}`, text: text as string, limit: STEP_LIMITS.notRun })),
  ...Object.entries(EXAMPLE_NOT_RUN).map(([reason, text]) => ({ where: `not run in the example ${reason}`, text, limit: STEP_LIMITS.notRun })),
  ...Object.entries(EXAMPLE_WHAT).map(([id, text]) => ({ where: `example ${id}.what`, text, limit: STEP_LIMITS.what })),
  { where: "example answer.look", text: EXAMPLE_ANSWER_LOOK, limit: STEP_LIMITS.look },
  { where: "example note", text: EXAMPLE_LIBRARY_NOTE.text, limit: NOTE_LIMITS.paragraphs },
  ...Object.entries(PART_WORDS).flatMap(([station, parts]) => Object.entries(parts).map(([part, text]) => ({ where: `part ${station}.${part}`, text, limit: STATION_LIMITS.part }))),
  ...Object.entries({ check: CHECK_WORDS, own: OWN_WORDS, faiss: FAISS_WORDS, search: SEARCH_WORDS }).flatMap(([about, texts]) =>
    Object.entries(texts).map(([field, text]) => ({ where: `${about} ${field}`, text: text as string, limit: field === "name" ? OWN_LIMITS.name : OWN_LIMITS.text })),
  ),
  { where: "timings withheld", text: TIMINGS_WITHHELD, limit: STEP_LIMITS.timingsWithheld },
  ...Object.values(TWO_HALVES).map((text) => ({ where: "two halves", text, limit: STEP_LIMITS.twoHalves })),
  { where: "passages as questions", text: PASSAGES_AS_QUESTIONS, limit: LAB_TEXT_LIMITS.passagesAsQuestions },
  { where: "map shows", text: mapShows([0.9, 0.0999]), limit: LAB_TEXT_LIMITS.mapShows },
];

/** Splits at full stops and question marks with a space or nothing after them, so not at the one in "0.031". */
const sentencesOf = (text: string) => text.split(/[.?](?=\s|$)/).filter((part) => part.trim());
const sentences = (text: string) => sentencesOf(text).length;

const repeated = (values: readonly string[]) => values.filter((value, i) => values.indexOf(value) !== i);

/** A file of the server's own code. */
const server = (file: string) => readFileSync(path.resolve(__dirname, "../../../src", file), "utf8");

/** A file that shows something, as it is written. */
const component = (file: string) => readFileSync(path.resolve(__dirname, "../../src/components", file), "utf8");

describe("the texts that teach", () => {
  it("has a limit for every text", () => {
    expect(FIELDS.filter(({ limit }) => limit === undefined).map(({ where }) => where)).toEqual([]);
  });

  it("has no empty text, and none over its length limit", () => {
    expect(TEXTS.filter(({ text }) => !text || text !== text.trim())).toEqual([]);
    expect(TEXTS.filter(({ text, limit }) => text.length > limit).map(({ where, text, limit }) => `${where}: ${text.length} of ${limit}`)).toEqual([]);
  });

  it("takes no more sentences than there is room for", () => {
    const tooLong = (entries: object, field: string, most: number) =>
      Object.entries(entries).filter(([, entry]) => sentences(entry[field]) > most).map(([id]) => `${id}.${field}`);
    expect([
      ...tooLong(STEPS, "what", 1),
      ...tooLong(STEPS, "how", 3),
      ...Object.values(EXAMPLE_WHAT).filter((text) => sentences(text) > 1),
      ...tooLong(INDEXES, "idea", 1),
      ...tooLong(FAMILY_WORDS, "line", 2),
      ...tooLong(SETTINGS, "what", 1),
      ...tooLong(STATION_WORDS, "what", 2),
      ...tooLong(LAB_GUIDE, "learn", 1),
      ...tooLong(GLOSSARY, "definition", 2),
    ]).toEqual([]);
  });

  it("has a step's setting and what to try in one line each, for every step that opens by itself", () => {
    const inner = ["restated", "reworded", "question_vector"]; // told inside another
    const opening = Object.entries(STEPS).filter(([id]) => !inner.includes(id));
    expect(opening.flatMap(([id, { inShort, tryThis }]) => (inShort && [inShort, tryThis].every((line) => line.length <= 100 && sentences(line) === 1) ? [] : [id]))).toEqual([]);
    expect(inner.filter((id) => STEPS[id as keyof typeof STEPS].inShort)).toEqual([]);
  });

  it("has no em dash and no exclamation mark", () => {
    expect(TEXTS.filter(({ text }) => /[—!]/.test(text))).toEqual([]);
  });

  it("names nothing twice", () => {
    expect(repeated([...FILE_STEPS, ...ANSWER_STEPS])).toEqual([]);
    expect(repeated(LAB_GUIDE.map((experiment) => experiment.id))).toEqual([]);
    // Two metrics are called the same everywhere, for an index and for a whole search or answer. Here each has a plain name of its own.
    expect(repeated(Object.values(GLOSSARY).map((entry) => entry.term))).toEqual(["mean reciprocal rank (MRR)", "latency"]);
    expect(repeated(Object.values(GLOSSARY).map((entry) => entry.name))).toEqual([]);
    expect(repeated(Object.values(STEPS).map((step) => step.name))).toEqual([]);
  });

  it("keeps the sum of the merge on one line", () => {
    const withIt = TEXTS.filter(({ text }) => /1\s*\/\s*\(60/.test(text));
    expect(withIt.map(({ where }) => where)).toEqual(expect.arrayContaining(["step merge.how", "glossary rrf.definition", "glossary rrf-k.definition"]));
    expect(withIt.filter(({ text }) => !text.includes(RRF_SHARE))).toEqual([]);
    expect(RRF_SHARE.replaceAll("\u00a0", " ")).toBe("1 / (60 + its place)");
    expect(RRF_SHARE).not.toContain(" ");
  });

  it("says of the time per question that it is the middle one, as the lab and the server show it", () => {
    expect(summarizeTimes([1, 2, 9])).toMatchObject({ median: 2, mean: 4 });
    for (const file of ["indexes/lab/measure/Numbers.tsx", "indexes/lab/StressReport.tsx", "home/lab/measure.ts"]) expect(component(file)).toMatch(/time(\.|: \{ )median/);
    expect(component("indexes/CompareRecipes.tsx")).toContain("time: (row) => row.latency_ms_p50");
    expect(MEASURES.time.what).toContain("half of the questions took less, half took more");
  });

  it("gives every measured number from the one list of them, and lists none that nobody gives", () => {
    const measured: readonly string[] = Object.values(MEASURED);
    expect(TEXTS.filter(({ text }) => /in our test/i.test(text) && !measured.some((sentence) => text.includes(sentence)))).toEqual([]);
    expect(measured.filter((sentence) => !/in our test/i.test(sentence))).toEqual([]);
    // A drawing can give one, too.
    const drawings = codeIn("src/components/learn");
    expect(Object.entries(MEASURED).filter(([key, sentence]) => !TEXTS.some(({ text }) => text.includes(sentence)) && !drawings.includes(`MEASURED.${key}`))).toEqual([]);
  });
});

describe("what was measured with the settings the lab starts with", () => {
  const starting = (kind: IndexKind) => suggestedParams(recipeFor(kind), 1000, DEFAULTS.embedding.dimension);

  it("names those settings. When this fails they were changed, and the numbers have to be measured again", () => {
    const { nlist, nprobe } = starting("ivf");
    for (const sentence of [MEASURED.clustersFound, MEASURED.clustersCompared]) expect(sentence).toContain(`with 1,000 passages, searching ${nprobe} of ${nlist} cells`);
    expect(MEASURED.compressedFound).toContain(`after re-checking the best ${starting("pq").rerank}.`);

    const trees = starting("trees");
    expect(MEASURED.treesFound).toContain(`${trees.n_trees} trees and ${trees.search_k} candidates`);
    expect(MEASURED.treesKept).toContain(`the planes of ${trees.n_trees} trees`);
    const twoPart = starting("imi");
    expect(MEASURED.twoPartFound).toContain(`searching ${twoPart.nprobe} cells`);
    expect(MEASURED.twoPartCompared).toContain(`${2 * 2 ** twoPart.imi_bits} centres made ${(4 ** twoPart.imi_bits).toLocaleString("en-US")} cells`);
    const byGraph = starting("ivfhnsw");
    expect(MEASURED.centersByGraphFound).toContain(`searching ${byGraph.nprobe} of ${byGraph.nlist} cells`);
    expect(byGraph.nlist).toBeGreaterThan(3.5 * nlist);
    expect(byGraph.nlist).toBeLessThan(4.5 * nlist);
    const signatures = starting("lsh");
    expect(MEASURED.signaturesFound).toContain(`${signatures.lsh_bits} bits found`);
    for (const [kind, sentence] of [["sq", MEASURED.roundedFound], ["lsh", MEASURED.signaturesFound], ["hnswpq", MEASURED.graphOfCodesFound]] as const) {
      expect(sentence).toContain(`after re-checking the best ${starting(kind).rerank}.`);
    }
    // The same kind measured once: what one sentence says of Clusters or Compressed, another does not say otherwise.
    expect([MEASURED.centersByGraphCompared, MEASURED.clustersCompared].filter((sentence) => !sentence.includes("386"))).toEqual([]);
    expect([MEASURED.rotatedFound, MEASURED.graphOfCodesFound, MEASURED.compressedFound].filter((sentence) => !sentence.includes("71%"))).toEqual([]);
  });

  it("names the settings its bytes are for", () => {
    expect([INDEXES.sq.trade.memory, starting("sq").sq_bits]).toEqual([expect.stringContaining("At 8 bits"), 8]);
    expect([INDEXES.lsh.trade.memory, starting("lsh").lsh_bits]).toEqual([expect.stringContaining("At 512 bits"), 512]);
    expect([INDEXES.hnswpq.trade.memory, starting("hnswpq").M, starting("hnswpq").m]).toEqual([expect.stringContaining("about 140 bytes for each vector, beside 48 for a code of 48 parts at 8 bits"), 16, 48]);
  });
});

describe("the bytes the texts give", () => {
  /** Vectors of made-up numbers: what an index keeps does not depend on what is in them. */
  const madeUp = (count: number, dim: number): Vectors => {
    const random = rng(1);
    const data = Float32Array.from({ length: count * dim }, () => random() - 0.5);
    normalizeRows(data, dim);
    return { data, count, dim };
  };
  const built = (kind: IndexKind, count: number, dim: number, settings: Record<string, number>) => {
    const recipe = recipeFor(kind);
    return recipe.build(madeUp(count, dim), suggestedParams(recipe, count, dim, settings), 1).bytes;
  };
  /** What one more vector adds. */
  const each = (kind: IndexKind, settings: Record<string, number>) => (built(kind, 160, 384, settings) - built(kind, 80, 384, settings)) / 80;

  it("are those the lab's code keeps for each vector", () => {
    expect(each("sq", { sq_bits: 8 })).toBe(384);
    expect(each("sq", { sq_bits: 6 }) - each("sq", { sq_bits: 4 })).toBe(2 * 48);
    expect(each("lsh", { lsh_bits: 512 })).toBe(64);
    expect(each("lsh", { lsh_bits: 544 }) - each("lsh", { lsh_bits: 512 })).toBe(4);
    // Codes are packed, so with 4 bits for a part they are half as long as with 8. The texts give 48 bytes for 48 parts at 8 bits.
    const codes = { m: 48, nbits: 4 };
    expect(each("pq", codes)).toBe(48 / 2);
    const links = each("hnswpq", codes) - each("pq", codes);
    expect(Math.round(links / 10) * 10).toBe(140);
  });

  it("are those of the table for the turn, which grows with the numbers and not with the vectors", () => {
    const turn = (dim: number) => {
      const settings = { m: 4, nbits: 4, opq_iters: 0 };
      return built("opq", 64, dim, settings) - built("pq", 64, dim, settings);
    };
    expect([turn(16), turn(32)]).toEqual([16 * 16 * 4, 32 * 32 * 4]);
    const forAPassage = `${((384 * 384 * 4) / 1e6).toFixed(1)} MB for 384 numbers`;
    for (const kind of ["opq", "opqivfpq"] as const) expect(INDEXES[kind].trade.memory).toContain(forAPassage);
  });
});

describe("what a server can change", () => {
  /** What a setting of the server is while nobody has set it: the value beside its name in `src/config.py`. */
  const config = server("config.py");
  const unset = (group: string, name: string) => {
    const [, settings] = config.split(`class ${group}(BaseModel):`);
    const [, value] = settings.split(/^class /m)[0].match(new RegExp(`^ {4}${name}: [^=]+ = (.+?)(?: +#.*)?$`, "m"))!;
    return value.match(/^Field\(default=([^,)]+)/)?.[1] ?? value;
  };

  it("is given with the defaults of the server's own code", () => {
    const { cut, embedding, search, chat_model, limits } = DEFAULTS;
    expect(Number(unset("ChunkerSettings", "chunk_size"))).toBe(cut.chunk_size);
    expect(Number(unset("ChunkerSettings", "overlap"))).toBe(cut.overlap);
    expect(unset("EmbedderSettings", "model_name")).toBe("ENGLISH_EMBEDDER_MODEL");
    expect(config).toContain(`\nENGLISH_EMBEDDER_MODEL = "${embedding.model}"\n`);
    expect(unset("EmbedderSettings", "normalize")).toBe(embedding.normalized ? "True" : "False");
    expect(Number(unset("RetrievalSettings", "candidates_per_modality"))).toBe(search.passages_fetched);
    expect(Number(unset("RetrievalSettings", "rrf_k"))).toBe(search.merge_constant);
    expect(unset("QueryExpansionSettings", "enabled")).toBe(search.question_rewriting.on ? "True" : "False");
    expect(JSON.parse(unset("QueryExpansionSettings", "strategies"))).toEqual(search.question_rewriting.methods);
    expect(Number(unset("QueryExpansionSettings", "multi_query_count"))).toBe(REWORDING_DEFAULTS.wordings);
    expect(Number(unset("QueryExpansionSettings", "hyde_count"))).toBe(REWORDING_DEFAULTS.imagined_answers);
    expect(unset("RerankerSettings", "enabled")).toBe(search.second_reading.on ? "True" : "False");
    expect(unset("RerankerSettings", "model_name")).toBe(JSON.stringify(search.second_reading.model));
    expect(unset("LLMSettings", "model")).toBe(JSON.stringify(chat_model.model));
    expect(server("providers/ollama.py")).toContain(`name="${chat_model.provider}",\n    label="${chat_model.provider_label}"`);
    expect(unset("IngestionSettings", "max_file_size_bytes")).toBe(`${limits.largest_file_bytes / 1024 ** 2} * 1024 * 1024`);
    expect([unset("IngestionSettings", "max_chunks"), unset("IngestionSettings", "max_chunks_per_user")]).toEqual(["None", "None"]);
    expect(server("api/schemas.py")).toContain(`k_docs: int = Field(default=${search.passages_sent},`);
  });

  it("leaves out what the server leaves out by default, in the server's words", () => {
    expect(DEFAULTS.left_out.map(({ step }) => step)).toEqual(["question_rewriting", "second_reading"]);
    const study = server("api/routes/study.py");
    for (const { why, reason } of DEFAULTS.left_out) {
      expect(study).toContain(`SWITCHED_OFF = "${why}"`);
      expect(study).toContain(`("${reason}", SWITCHED_OFF)`);
    }
  });

  it("is called a default wherever a step gives its number, beside a server that may have another", () => {
    const { cut, embedding } = DEFAULTS;
    const number = new RegExp(`\\b(${[cut.chunk_size, cut.overlap, embedding.dimension].join("|")})\\b`);
    const said = inside([STEPS.cut, STEPS.embed]).flatMap(sentencesOf).filter((sentence) => number.test(sentence));
    expect(said).toHaveLength(3);
    expect(said.filter((sentence) => !/default/i.test(sentence))).toEqual([]);
    expect(inside(LAB_GUIDE[0].learn)[0]).not.toMatch(number);
  });

  it("does not include how long an answer may be, or how much chance there is in it", () => {
    const answers = server("rag_pipeline.py").match(/^ +max_tokens=(\d+), temperature=([\d.]+)/m)!;
    expect(GLOSSARY["max-tokens"].definition).toContain(` ${answers[1]} here through Ollama`);
    expect(GLOSSARY.temperature.definition).toContain(` at ${answers[2]} from some providers`);
    expect(server("runtime_config.py")).not.toMatch(/"(max_tokens|temperature|top_n)"/);
    // On a site with the room Build a pipeline can set both: chaptersWithRooms.test.tsx.
    for (const text of [GLOSSARY["max-tokens"].definition, GLOSSARY.temperature.definition, STEPS.answer.setting]) expect(text).not.toContain("default");
    expect(STEPS.answer.setting).toContain("is not a setting");
  });
});

describe("what a chat model is sent along with the prompt", () => {
  const providers = ["anthropic", "gemini", "ollama", "openai_compat"].flatMap((file) => server(`providers/${file}.py`).split(/^(?=class )/m).slice(1));
  const sentBy = (setting: RegExp) => providers.filter((code) => setting.test(code)).map((code) => code.match(/^class (\w+?)Provider/)![1]);

  it("has a plain name and its usual one", () => {
    expect((["stream", "reasoning-effort", "include-usage", "fallbacks"] as const).map((id) => [GLOSSARY[id].name, GLOSSARY[id].term])).toEqual([
      ["Sent word by word", "streaming"], ["How hard it thinks first", "reasoning effort"], ["Counts its tokens", "include_usage"], ["Another model if it declines", "fallbacks"],
    ]);
  });

  it("is said of the providers that the server sends it to, and of no others", () => {
    expect(sentBy(/"effort": "low"|REASONING_EFFORT = "low"/)).toEqual(["Anthropic", "OpenAI"]);
    expect(GLOSSARY["reasoning-effort"].definition).toContain("OpenAI and Anthropic are asked for “low”");
    expect(sentBy(/COUNT_TOKENS = \{"stream_options": \{"include_usage": True\}\}/)).toEqual(["OpenAI"]);
    expect(GLOSSARY["include-usage"].definition).toContain("Only OpenAI has to be asked");
    expect(sentBy(/"fallbacks": "default"/)).toEqual(["Anthropic"]);
    expect(GLOSSARY.fallbacks.definition).toContain("Only Anthropic is sent this, and it picks the model");
  });
});

describe("the steps", () => {
  it("has every step in one of the two lists", () => {
    expect([...FILE_STEPS, ...ANSWER_STEPS].sort()).toEqual(Object.keys(STEPS).sort());
  });

  it("comes in the order of the server's code", () => {
    // RAGPipeline.ingest_files, then RAGPipeline.ask and HybridRetriever.search, which embeds the question and compares vectors before words.
    expect(FILE_STEPS).toEqual(["read", "cut", "embed", "store"]);
    expect(ANSWER_STEPS).toEqual([
      "question", "restated", "reworded", "question_vector", "meaning_search", "word_search", "merge", "second_reading", "sent_on", "prompt", "answer",
    ]);
  });

  it.each([...FILE_STEPS, ...ANSWER_STEPS])("names a shared word in %s", (id) => {
    const shared: string[] = SHARED_WORDS.map(([, term]) => term);
    const named = [STEPS[id].term, ...STEPS[id].words].map((entry) => GLOSSARY[entry].term);
    expect(named.filter((term) => shared.includes(term))).not.toEqual([]);
  });

  it("calls a step what the glossary calls its term", () => {
    // A question is embedded as a passage is, so that term belongs to two steps.
    const others = Object.entries(STEPS).filter(([id]) => id !== "question_vector");
    expect(others.filter(([, step]) => step.name !== GLOSSARY[step.term].name)).toEqual([]);
  });

  it("says of a stored file that is added again what the server does with it", () => {
    const pipeline = server("rag_pipeline.py");
    // A file that is cut into just the passages it is stored with is left alone, unless another model made its vectors. Of any other, all are exchanged.
    expect(pipeline).toContain('if doc_id in embed_again or {c["chunk_id"] for c in chunks} != stored[doc_id]');
    expect(pipeline).toContain("() if reset else self._embedded_otherwise(cuts)");
    expect(pipeline).toContain("{chunk_id for doc_id in changed for chunk_id in stored[doc_id]}");
    expect(STEPS.store.how).toContain("with the same cut and the same model nothing changes, and otherwise its new passages take the place of the old ones");
    expect(STEPS.store.tryThis).toContain("nothing is stored twice");
    // Vectors of another length cannot stand in one store with the old ones, so nothing is served.
    expect(pipeline).toContain("Switch back, or delete all files and add them again.");
    expect(STEPS.embed.setting).toContain("old files are found by their words only until they are added again");
    expect(STEPS.embed.setting).toContain("nothing is found until all files are deleted and added again");
  });

  it("says where in Ask the two choices are that everyone has", () => {
    const [column, box] = [component("ask/Side.tsx"), component("ask/Composer.tsx")];
    expect(STEPS.question.setting).toContain("“Look in”, in Ask: at the foot of the left column, or under the question box on a small screen.");
    expect(column.indexOf("<ConversationList")).toBeLessThan(column.indexOf("<Library />"));
    expect(column).toContain("<p>Look in</p>");
    expect(box).toContain("lookIn && <Choice label=\"Look in\"");
    expect(STEPS.sent_on.setting).toContain("“Passages to read”, under the box you ask in.");
    expect(box).toContain("<Choice label=\"Passages to read\"");
    expect(box.indexOf("<textarea")).toBeLessThan(box.indexOf("<GoesBy lookIn"));
  });

  it("says of every step a server may leave out what happens then", () => {
    const optional = Object.entries(STEPS).filter(([, step]) => step.leftOut).map(([id]) => id);
    expect(optional).toEqual(["restated", "reworded", "second_reading", "prompt", "answer"]);
  });
});

describe("the example for someone without an account", () => {
  /** What they do not have: a server, its settings, the rooms, files of their own that were already searched, a question they typed. */
  const NOT_THEIRS = /This server|Settings|The admin|\bIndexes\b|“(Look in|Passages|Try a|See them)|\byour files\b|\byou typed\b|\byour words\b/;
  const reasons = questions.flatMap(({ steps: { question } }) => [question.restated.reason, question.reworded.reason] as NotRun[]);

  it("reads what each step does in words that send them to nothing they do not have", () => {
    const said = [...ANSWER_STEPS.map((id) => EXAMPLE_WHAT[id] ?? STEPS[id].what), EXAMPLE_ANSWER_LOOK, ...reasons.map((reason) => EXAMPLE_NOT_RUN[reason]), ...inside(EXAMPLE_LIBRARY_NOTE)];
    expect(said.filter((text) => NOT_THEIRS.test(text))).toEqual([]);
    // Each stands there because the words of Ask would do that.
    for (const text of [STEPS.question.what, STEPS.answer.what, STEPS.answer.look, ...SMALL_LIBRARY_NOTE.paragraphs]) expect(said).not.toContain(text);
  });

  it("reads nothing about themselves in the closed steps, and the same numbers as in Ask", () => {
    for (const { question, steps } of questions as unknown as readonly Answered[]) {
      const inAsk = linesOf({ question, steps, standing: "over" });
      const here = exampleLines(steps);
      const said = Object.values({ ...inAsk, question: { said: here.question }, prompt: { said: here.prompt }, answer: { said: here.answer } }).map((line) => line.said);
      expect(said).toHaveLength(8);
      expect(said.filter((text) => !text || /\byou/i.test(text))).toEqual([]);
      const numbers = (text = "") => text.match(/[\d,]+/g);
      expect(numbers(here.prompt)).toEqual(numbers(inAsk.prompt.said));
      expect(here.prompt).toMatch(/^3 passages and the question, [\d,]+ characters in all$/);
    }
  });

  it("is told what the example really did", () => {
    expect(library.documents).toHaveLength(4);
    for (const { steps } of questions) {
      expect(steps.question.searched).toBe(steps.question.asked);
      expect([steps.question.restated.reason, steps.question.reworded.reason]).toEqual(["first_question", "switched_off"]);
      expect(steps.second_reading.ran).toBe(true);
      expect(steps.answer.model).toBeNull(); // written in advance
    }
  });
});

describe("the indexes", () => {
  it("has a text for every index, setting and measure", () => {
    expect(Object.keys(INDEXES).sort()).toEqual([...KINDS].sort());
    expect(Object.keys(SETTINGS).sort()).toEqual([...SETTING_KEYS].sort());
    expect(Object.keys(MEASURES).sort()).toEqual([...MEASURE_KEYS].sort());
  });

  it("tells a search in three or four steps", () => {
    expect(Object.values(INDEXES).filter(({ search }) => search.length < 3 || search.length > 4)).toEqual([]);
  });

  it("says what each index trades, and what raising each setting does, for every aspect", () => {
    const aspects = Object.keys(ASPECTS);
    for (const index of Object.values(INDEXES)) expect(Object.keys(index.trade)).toEqual(aspects);
    for (const setting of Object.values(SETTINGS)) expect(Object.keys(setting.raising)).toEqual(aspects);
  });

  it("calls settings and other indexes by their names", () => {
    const names = [...Object.values(SETTINGS).map(({ label }) => label), ...Object.values(INDEXES).map(({ name }) => name)];
    const named = namedIn([INDEXES, SETTINGS, FAMILY_WORDS, STATION_WORDS, PART_WORDS, CHECK_WORDS, OWN_WORDS, FAISS_WORDS, SEARCH_WORDS].flatMap(inside));
    expect(named).toEqual(expect.arrayContaining(["Cells searched", "Candidates collected", "Compressed"]));
    expect(named.filter((name) => !names.includes(name))).toEqual(["Approximate Nearest Neighbors Oh Yeah"]);
  });

  it("has the words for a setting by its key, and none for a key the lab does not have", () => {
    for (const key of SETTING_KEYS) expect(settingText(key)).toBe(SETTINGS[key as keyof typeof SETTINGS]);
    expect(() => settingText("nothing")).toThrow("nothing");
  });

  it("says what every choice at a station does, and what no choice does", () => {
    const own = composedFor("custom")!;
    for (const station of STATIONS) {
      const { choices = [] } = own.params.find(({ key }) => key === station)!;
      const said = choices.map(({ value }) => whatPartDoes(station, own.planOf({ [station]: value })[station]));
      expect(said).toHaveLength(Object.keys(PART_WORDS[station]).length);
      expect(new Set(said)).toEqual(new Set(Object.values(PART_WORDS[station])));
    }
    expect(whatPartDoes("change", null)).toBe("They stay as the embedding model made them.");
  });

  it("says what share of the differences a map shows, as it is given", () => {
    expect(mapShows([0.14, 0.1])).toContain(" 24% of the differences ");
  });
});

describe("the glossary", () => {
  it.each(SHARED_WORDS)("has “%s”, usually called %s", (name, term) => {
    expect(Object.values(GLOSSARY).filter((entry) => entry.name === name && entry.term === term)).toHaveLength(1);
  });

  it("explains every index, setting and measure under its own id", () => {
    expect([...KINDS, ...SETTING_KEYS, ...MEASURE_KEYS].filter((id) => !(id in GLOSSARY))).toEqual([]);
  });

  it("explains what the server's comparison of its indexes gives", () => {
    const given = [...server("indexing/benchmark.py").matchAll(/^ {4}(mrr|ndcg)(?:_at_k)?: float$/gm)].map(([, id]) => id as GlossaryId);
    expect(given.sort()).toEqual(["mrr", "ndcg"]);
    expect(given.map((id) => GLOSSARY[id].short)).toEqual(["MRR", "NDCG"]);
  });

  it("calls a part of an index what the lab calls it", () => {
    const { change, sort, keep, visit } = Object.fromEntries(composedFor("custom")!.params.map(({ key, choices = [] }) => [key, choices]));
    const { opq, pca, ...rest } = GLOSSARY;
    expect(change.slice(1).map(({ label, term }) => [label, term])).toEqual([[opq.name.split(" + ")[0], opq.term], [pca.name, pca.short]]);
    expect(sort.slice(1).map(({ label, term }) => [label, term])).toEqual((["ivf", "ivfhnsw", "imi"] as const).map((id) => [rest[id].name, rest[id].term]));
    expect(keep.slice(1).map(({ label, term }) => [label, term])).toEqual((["sq", "pq", "lsh"] as const).map((id) => [rest[id].name, rest[id].term]));
    expect(visit[1].term).toBe(rest.hnsw.term);
  });

  it("has something in every group", () => {
    const used = new Set(Object.values(GLOSSARY).map((entry) => entry.group));
    expect(GLOSSARY_GROUPS.map((group) => group.id).filter((id) => !used.has(id))).toEqual([]);
  });

  it("gives an entry as the kit's terms take it: the short form where there is one, and the way to the rest", () => {
    expect(termOf("rrf")).toEqual({ name: "Merge", term: "RRF", explanation: { text: GLOSSARY.rrf.definition, more: "/learn/glossary#rrf" } });
    expect(termOf("bm25")).toEqual({ name: "Word search", term: "BM25", explanation: { text: GLOSSARY.bm25.definition, more: "/learn/glossary#bm25" } });
  });
});

describe("the lab guide", () => {
  it("has six experiments of two or three steps each, from the files to the indexes", () => {
    expect(LAB_GUIDE.map((experiment) => experiment.room.href)).toEqual(["/files", "/ask", "/ask", "/indexes", "/indexes", "/indexes"]);
    expect(LAB_GUIDE.filter(({ steps }) => steps.length < 2 || steps.length > 3)).toEqual([]);
  });

  it("calls everything to press or to look for by the name it has in the app", () => {
    const named = namedIn(LAB_GUIDE.flatMap(({ steps, notice }) => [...steps, notice]));
    expect(named).toEqual(expect.arrayContaining(["Try another cut", "Passages only", "How this answer was made", "Try a question", "Benchmark", "Start the stress test"]));
    // The names of steps, indexes, settings and measures reach the pages from these texts.
    const ours: string[] = [
      ...[STEPS, INDEXES].flatMap((texts) => Object.values(texts).map(({ name }) => name)),
      ...[SETTINGS, MEASURES].flatMap((texts) => Object.values(texts).map(({ label }) => label)),
    ];
    expect(calledNowhere(named.filter((name) => !ours.includes(name)), codeIn("src/components"))).toEqual([]);
  });
});
