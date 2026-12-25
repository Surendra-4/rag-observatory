import type { StudySetup } from "@/lib/api/study";

const TURNED_OFF = "It is turned off. The admin can turn it on in Settings.";

/**
 * What a server works with while nobody has set anything else, in the shape in which `GET /study/setup` says it. The
 * texts take every "by default" from here, and `tests/unit/learn.test.ts` holds it against the server's own code.
 */
export const DEFAULTS = {
  hosted: false,
  cut: { chunk_size: 500, overlap: 50 },
  embedding: { model: "all-MiniLM-L6-v2", dimension: 384, normalized: true },
  search: {
    passages_fetched: 10,
    merge_constant: 60,
    question_rewriting: { on: false, methods: ["multi_query"], follow_ups: true },
    second_reading: { on: false, model: "cross-encoder/ms-marco-MiniLM-L-6-v2" },
    passages_sent: 3,
  },
  chat_model: { provider: "ollama", provider_label: "Ollama (local)", model: "tinyllama" },
  limits: { largest_file_bytes: 100 * 1024 * 1024, passages_per_account: null, passages_in_all: null },
  left_out: [
    { step: "question_rewriting", reason: "switched_off", why: TURNED_OFF },
    { step: "second_reading", reason: "switched_off", why: TURNED_OFF },
  ],
} satisfies StudySetup;

/** How many of each the chat model writes once rewording is turned on. */
export const REWORDING_DEFAULTS = { wordings: 3, imagined_answers: 1 } as const;
