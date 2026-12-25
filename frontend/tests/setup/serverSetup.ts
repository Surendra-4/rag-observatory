import type { StudySetup } from "@/lib/api/study";

// The reasons in the words of src/api/routes/study.py.
export const OFF = "It is turned off. The admin can turn it on in Settings.";
export const NO_CHAT_MODEL = "No chat model is set up yet. The admin can choose a provider and add its API key in Settings.";
export const MODEL_NOT_IN_USE = "The chat model chosen for this server cannot be used right now. The admin can see why in Settings.";
export const NO_OLLAMA = "Ollama, the program that runs the chat model, cannot be reached. It has to be started, or the admin can choose another model in Settings.";
export const NO_RERANKER = "The model that does it is not installed on this server.";
export const NOT_DOWNLOADED = "It is turned off, and its model is not on this server yet. The admin can turn it on in Settings, and the first search then downloads the model.";
export const NOT_IN_OLLAMA = "Ollama, the program that runs the chat model, does not have this model. The admin can install or choose one in Settings.";
export const NO_OCR = "Tesseract, the program that reads it, is not installed on this server.";
export const NO_DISK = "This server keeps files in its database and has no disk of its own for indexes.";

/** GET /study/setup of a hosted server that leaves out all it can. */
export const HOSTED: StudySetup = {
  hosted: true,
  cut: { chunk_size: 500, overlap: 50 },
  embedding: { model: "all-MiniLM-L6-v2", dimension: 384, normalized: true },
  search: {
    passages_fetched: 10, merge_constant: 60, question_rewriting: { on: false, methods: ["multi_query"], follow_ups: false },
    second_reading: { on: false, model: "cross-encoder/ms-marco-MiniLM-L-6-v2" }, passages_sent: 3,
  },
  chat_model: null,
  limits: { largest_file_bytes: 32 * 1024 * 1024, passages_per_account: 1000, passages_in_all: 3000 },
  left_out: [
    { step: "text_in_pictures", reason: "not_installed", why: NO_OCR }, { step: "question_rewriting", reason: "switched_off", why: OFF },
    { step: "second_reading", reason: "switched_off", why: OFF }, { step: "answer", reason: "no_chat_model", why: NO_CHAT_MODEL },
    { step: "server_indexes", reason: "no_disk", why: NO_DISK },
  ],
};

/** And of a full server that leaves nothing out and has no limits. */
export const FULL: StudySetup = {
  hosted: false,
  cut: HOSTED.cut,
  embedding: { ...HOSTED.embedding, normalized: false },
  search: {
    ...HOSTED.search, question_rewriting: { on: true, methods: ["multi_query", "hyde"], follow_ups: true }, second_reading: { on: true, model: "a-reranker" },
  },
  chat_model: { provider: "ollama", provider_label: "Ollama (local)", model: "tinyllama" },
  limits: { largest_file_bytes: 100 * 1024 * 1024, passages_per_account: null, passages_in_all: null },
  left_out: [],
};
