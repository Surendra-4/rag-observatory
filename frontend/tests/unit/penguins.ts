import type { AnswerStep, PromptStep, QuestionVector, RankedList, SearchSteps, StepPassage } from "@/lib/api/steps";
import questionsFile from "@/content/example/questions.json";
import { packed } from "./studyServer";

/*
 * The full example of the steps contract: "And what do they eat?", asked after "Where do penguins live?", by a member
 * of a server where rewording and the second reading are switched off. Then the same question for the admin of one
 * where everything runs.
 */

export const PENGUINS = "doc_fda31913de836d4b:0:fda31913";
export const COLONIES = "doc_c6b7352199e34a31:0:c6b73521";
export const CAMELS = "doc_52311e6915dd245a:0:52311e69";
export const OTTERS = "doc_48cc9a8882036fbb:0:48cc9a88";

const passage = (chunkId: string, document_name: string, text: string): StepPassage => ({
  doc_id: chunkId.split(":")[0], document_name, chunk_index: 0, page_number: null, text, chars: text.length,
});

const passages: Record<string, StepPassage> = {
  [PENGUINS]: passage(PENGUINS, "Penguins.txt", "Penguins live in Antarctica. Penguins eat fish, krill and squid, and they dive for them."),
  [COLONIES]: passage(COLONIES, "Colonies.txt", "A penguin colony can hold thousands of birds. They huddle together to keep warm."),
  [CAMELS]: passage(CAMELS, "Camels.txt", "Camels live in deserts and store fat in their humps. They eat thorny plants."),
  [OTTERS]: passage(OTTERS, "Otters.txt", "Otters float on their backs and crack shells open with a stone."),
};

const list = (label: string, query: string, ...found: Array<[chunk_id: string, score: number]>): RankedList => ({
  label, query, passages: found.map(([chunk_id, score], i) => ({ chunk_id, rank: i + 1, score })),
});

const EAT = "What do penguins eat?";
const MODEL = "sentence-transformers/all-MiniLM-L6-v2";
/** Of four numbers, where a real one has 384. */
const question_vector: QuestionVector = { text: EAT, model: MODEL, dimension: 4, normalized: true, vectors_b64: packed([[0.7, 0.7, -0.1, 0.1]]) };

export const followUp: SearchSteps = {
  timings: "withheld",
  question: {
    asked: "And what do they eat?",
    searched: EAT,
    restated: {
      ran: true, reason: null, method: "chat_model", problem: null, model: "openai/gpt-oss-120b",
      messages: [{
        role: "user",
        content: "Rewrite the last question so that it can be understood without the conversation. Keep its language and meaning, and add nothing new. Do not answer it. Reply with the rewritten question alone, on one line.\n\nQuestion: Where do penguins live?\nAnswer: In Antarctica.\n\nLast question: And what do they eat?\nRewritten question:",
      }],
      reply: EAT,
    },
    reworded: { ran: false, reason: "switched_off", methods: [], model: null, phrasings: [], imagined_answers: [], errors: [] },
  },
  word_search: {
    ran: true, reason: null, candidates: 10,
    lists: [list("bm25:original", EAT, [PENGUINS, 0.7939473390579224], [CAMELS, 0.33928200602531433], [COLONIES, 0.32254111766815186])],
  },
  meaning_search: {
    ran: true, reason: null, candidates: 10, model: MODEL, method: "scan", index_name: null, question_vector,
    lists: [list("vector:original", EAT, [PENGUINS, 0.7278125286102295], [COLONIES, 0.5876761674880981], [CAMELS, 0.30292409658432007], [OTTERS, 0.24836182594299316])],
  },
  merge: {
    ran: true, reason: null, rrf_k: 60, kept: 2,
    passages: [
      { chunk_id: PENGUINS, rank: 1, score: 0.03278688524590164, ranks: { "vector:original": 1, "bm25:original": 1 } },
      { chunk_id: COLONIES, rank: 2, score: 0.03200204813108039, ranks: { "vector:original": 2, "bm25:original": 3 } },
      { chunk_id: CAMELS, rank: 3, score: 0.03200204813108039, ranks: { "vector:original": 3, "bm25:original": 2 } },
      { chunk_id: OTTERS, rank: 4, score: 0.015625, ranks: { "vector:original": 4 } },
    ],
  },
  second_reading: { ran: false, reason: "switched_off", model: "cross-encoder/ms-marco-MiniLM-L-6-v2", query: null, passages: [], kept: 0 },
  sent_on: { ran: true, reason: null, k: 2, passages: [{ chunk_id: PENGUINS, rank: 1 }, { chunk_id: COLONIES, rank: 2 }] },
  passages,
};

export const followUpPrompt: PromptStep = {
  ran: true, reason: null, provider: "groq", provider_label: "Groq", model: "openai/gpt-oss-120b",
  messages: [
    { role: "system", content: questionsFile[0].steps.prompt.messages[0].content }, // the same for every question
    {
      role: "user",
      content: `=== 5d1f0c9ab372 earlier turns begin ===\nQuestion: Where do penguins live?\nAnswer: In Antarctica.\n=== 5d1f0c9ab372 earlier turns end ===\n\n=== 5d1f0c9ab372 passages begin ===\n[1] ${passages[PENGUINS].text}\n\n[2] ${passages[COLONIES].text}\n=== 5d1f0c9ab372 passages end ===\n\nQuestion: And what do they eat?`,
    },
  ],
  settings: { max_completion_tokens: 4096, temperature: 0.7, stream: true },
};

export const followUpAnswer: AnswerStep = {
  ran: true, reason: null, ended: "complete", message: null, stop_reason: "stop", model: "openai/gpt-oss-120b", tokens: { prompt: 187, answer: 64, thinking: 41 },
};

const DIET = "What is the diet of a penguin?";
const IMAGINED = "Penguins mostly eat fish and krill, which they catch while diving.";

export const everythingOn: SearchSteps = {
  timings: "exact", total_latency_ms: 2210.4,
  question: {
    asked: EAT, searched: EAT,
    restated: { ran: false, reason: "first_question", method: null, problem: null, model: null, messages: [], reply: null, latency_ms: null },
    reworded: {
      ran: true, reason: null, methods: ["multi_query", "hyde"], model: "openai/gpt-oss-120b",
      phrasings: [EAT, DIET], imagined_answers: [IMAGINED], errors: [], latency_ms: 2104.9,
    },
  },
  word_search: {
    ran: true, reason: null, candidates: 10,
    lists: [
      { ...list("bm25:original", EAT, [PENGUINS, 0.7939], [CAMELS, 0.3393], [COLONIES, 0.3225]), latency_ms: 0.4 },
      { ...list("bm25:variant_1", DIET, [PENGUINS, 0.4121], [COLONIES, 0.3218]), latency_ms: 0.3 },
    ],
  },
  meaning_search: {
    ran: true, reason: null, candidates: 10, model: MODEL, method: "scan", index_name: null, question_vector,
    lists: [
      { ...list("vector:original", EAT, [PENGUINS, 0.7278], [COLONIES, 0.5877], [CAMELS, 0.3029], [OTTERS, 0.2484]), latency_ms: 9.8 },
      { ...list("vector:variant_1", DIET, [PENGUINS, 0.6911], [COLONIES, 0.5493], [CAMELS, 0.3107], [OTTERS, 0.2195]), latency_ms: 9.1 },
      { ...list("vector:hyde_0", IMAGINED, [PENGUINS, 0.8106], [COLONIES, 0.4922], [CAMELS, 0.2841], [OTTERS, 0.2619]), latency_ms: 9.6 },
    ],
  },
  merge: {
    ran: true, reason: null, rrf_k: 60, kept: 4, latency_ms: 0.1,
    passages: [
      { chunk_id: PENGUINS, rank: 1, score: 5 / 61, ranks: { "vector:original": 1, "vector:variant_1": 1, "vector:hyde_0": 1, "bm25:original": 1, "bm25:variant_1": 1 } },
      { chunk_id: COLONIES, rank: 2, score: 4 / 62 + 1 / 63, ranks: { "vector:original": 2, "vector:variant_1": 2, "vector:hyde_0": 2, "bm25:original": 3, "bm25:variant_1": 2 } },
      { chunk_id: CAMELS, rank: 3, score: 3 / 63 + 1 / 62, ranks: { "vector:original": 3, "vector:variant_1": 3, "vector:hyde_0": 3, "bm25:original": 2 } },
      { chunk_id: OTTERS, rank: 4, score: 3 / 64, ranks: { "vector:original": 4, "vector:variant_1": 4, "vector:hyde_0": 4 } },
    ],
  },
  second_reading: {
    ran: true, reason: null, model: "cross-encoder/ms-marco-MiniLM-L-6-v2", query: EAT, kept: 2, latency_ms: 71.3,
    passages: [{ chunk_id: PENGUINS, rank: 1, score: 6.42 }, { chunk_id: CAMELS, rank: 2, score: -4.87 }, { chunk_id: COLONIES, rank: 3, score: -7.15 }, { chunk_id: OTTERS, rank: 4, score: -9.3 }],
  },
  sent_on: { ran: true, reason: null, k: 2, passages: [{ chunk_id: PENGUINS, rank: 1 }, { chunk_id: CAMELS, rank: 2 }] },
  passages,
};
