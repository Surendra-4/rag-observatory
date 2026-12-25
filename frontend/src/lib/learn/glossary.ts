/**
 * The terms a reader meets in the RAG Observatory, each with the plain name it goes by here.
 *
 * An index, a setting and a measure have the same id here as in `indexes.ts`, and take their words from there.
 * Numbers that a server can change are given as defaults, since the reader's server may have others.
 */

import type { IndexKind } from "@/lib/lab/types";
import { DEFAULTS } from "./defaults";
import { INDEXES, MEASURES, SETTINGS, type MeasureKey, type SettingKey } from "./indexes";

/** The parts of the glossary, in the order to show them. */
export const GLOSSARY_GROUPS = [
  { id: "files", title: "Files and passages" },
  { id: "search", title: "Searching" },
  { id: "answers", title: "Answers" },
  { id: "indexes", title: "Indexes" },
  { id: "measures", title: "Measuring" },
] as const;

type GlossaryEntry = {
  group: (typeof GLOSSARY_GROUPS)[number]["id"];
  /** What it is called here. */
  name: string;
  /** What it is usually called. */
  term: string;
  /** The usual term for where there is little room, if `term` is long. */
  short?: string;
  definition: string;
};

/** The most characters of each text. */
export const GLOSSARY_LIMITS = { name: 32, term: 45, short: 10, definition: 230 } as const;

const { cut, embedding, search } = DEFAULTS;

/** What a passage gets from each list it is in. The spaces do not break, so that it stays on one line. */
export const RRF_SHARE = `1\u00a0/\u00a0(${search.merge_constant}\u00a0+\u00a0its\u00a0place)`;

const index = (kind: IndexKind): GlossaryEntry => {
  const { name, term, idea, origin } = INDEXES[kind];
  return { group: "indexes", name, term, definition: `${idea} ${origin}` };
};
/** `name` is for a setting whose label alone is the name of something else, too. */
const setting = (key: SettingKey, name: string = SETTINGS[key].label): GlossaryEntry => ({ group: "indexes", name, term: key, definition: SETTINGS[key].what });
const measure = (key: MeasureKey, short?: string): GlossaryEntry => {
  const { label, term, what } = MEASURES[key];
  return { group: "measures", name: label, term, short, definition: what };
};

const entries = {
  // ---- Files and passages ---- //
  rag: {
    group: "files",
    name: "Answers from your files",
    term: "retrieval-augmented generation (RAG)",
    short: "RAG",
    definition: "Searching a set of documents first, then having a chat model write the answer from the passages found. The RAG Observatory works this way.",
  },
  loader: {
    group: "files",
    name: "Read the file",
    term: "loader",
    definition: "The part that turns a file into pages of plain text. Each type of file has its own.",
  },
  ocr: {
    group: "files",
    name: "Text in pictures",
    term: "optical character recognition (OCR)",
    short: "OCR",
    definition: "Reading the letters in a picture. A server that has a program for it does this for image files, but not for scanned pages inside a PDF.",
  },
  chunk: {
    group: "files",
    name: "Passage",
    term: "chunk",
    definition: `A piece of a file, up to about ${cut.chunk_size} characters by default. Searches look for passages, and answers cite them.`,
  },
  chunking: {
    group: "files",
    name: "Cut into passages",
    term: "chunking",
    definition: "Splitting the text of a file into passages. Here whole sentences go into a passage until the next one would make it too long.",
  },
  "chunk-size": {
    group: "files",
    name: "Passage size",
    term: "chunk size",
    definition: `How many characters a passage may have: ${cut.chunk_size} by default.`,
  },
  overlap: {
    group: "files",
    name: "Overlap",
    term: "chunk overlap",
    definition: `How many characters from the end of one passage are repeated at the start of the next: ${cut.overlap} by default, or a few fewer, so that it begins with a whole word.`,
  },
  indexing: {
    group: "files",
    name: "Store for searching",
    term: "indexing",
    definition: "Saving the passages in a form both searches can use: a vector for each, and a list of the words in it.",
  },
  embedding: {
    group: "files",
    name: "Turn into vectors",
    term: "embedding",
    definition: "Turning a text into a vector, with a model trained so that texts with similar meaning get similar vectors.",
  },
  "embedding-model": {
    group: "files",
    name: "The model that makes vectors",
    term: "embedding model",
    definition: `The model behind the vectors: ${embedding.model} by default. That one reads the first 256 tokens of a text and gives ${embedding.dimension} numbers.`,
  },
  vector: {
    group: "files",
    name: "A text as numbers",
    term: "vector",
    definition: "A list of numbers that stands for a text. Seen as an arrow, it points in nearly the same direction for texts that say similar things.",
  },
  dimension: {
    group: "files",
    name: "Numbers per vector",
    term: "dimension",
    definition: `How many numbers a vector has: ${embedding.dimension} with the default model.`,
  },
  normalized: {
    group: "files",
    name: "Scaled to length 1",
    term: "normalized",
    definition: "Said of vectors that have all been given the same length. Then only their direction counts when two of them are compared.",
  },
  "vector-store": {
    group: "files",
    name: "Where the vectors are kept",
    term: "vector store",
    definition: "The part of the server that keeps the vectors and finds the ones nearest to a question’s, also called a vector database. It is a database, ChromaDB or FAISS, depending on the server.",
  },
  token: {
    group: "files",
    name: "Word piece",
    term: "token",
    definition: "What a language model reads: a short word, or a part of a longer one. In English, 1,000 characters are roughly 200 to 250 tokens.",
  },

  // ---- Searching ---- //
  query: {
    group: "search",
    name: "The question",
    term: "query",
    definition: "What is searched for: your question as you typed it, or a fuller wording of it.",
  },
  "hybrid-search": {
    group: "search",
    name: "Both searches together",
    term: "hybrid search",
    definition: "Running word search and meaning search for the same question and merging what they find. Each can find passages that the other misses.",
  },
  bm25: {
    group: "search",
    name: "Word search",
    term: "BM25",
    definition: "A keyword search: it ranks passages by the words they share with the question. A rare word counts for more than a common one, and a short passage for more than a long one.",
  },
  stemming: {
    group: "search",
    name: "Cutting off endings",
    term: "stemming",
    definition: "Reducing words to a shared beginning, so that “renting” also finds “rents”. It does not connect “ran” with “run”.",
  },
  "stop-words": {
    group: "search",
    name: "Skipped words",
    term: "stop words",
    definition: "Very common words that word search leaves out, such as “the”, “is” and “of”. In English, “not” and “no” are among them.",
  },
  "vector-search": {
    group: "search",
    name: "Meaning search",
    term: "vector search",
    definition: "Also called semantic search: it ranks passages by how similar their vectors are to the question’s vector. It can find the same idea in other words.",
  },
  "cosine-similarity": {
    group: "search",
    name: "Similarity",
    term: "cosine similarity",
    definition: "How nearly two vectors point in the same direction. 1 means exactly the same, and around 0 means the texts have nothing to do with each other.",
  },
  candidates: {
    group: "search",
    name: "Shortlist",
    term: "candidates",
    definition: `What one step hands on for the next to choose from. Each of the two searches hands on its best ${search.passages_fetched} passages by default.`,
  },
  rrf: {
    group: "search",
    name: "Merge",
    term: "Reciprocal Rank Fusion (RRF)",
    short: "RRF",
    definition: `Makes one ranking out of several. By default a passage gets ${RRF_SHARE} from each ranking it is in, and the highest sum comes first.`,
  },
  "rrf-k": {
    group: "search",
    name: "Merging constant",
    term: "RRF k",
    definition: `The ${search.merge_constant} in ${RRF_SHARE}, which is the default. A smaller number makes the first places count for more.`,
  },
  reranker: {
    group: "search",
    name: "Second reading",
    term: "reranker (cross-encoder)",
    short: "reranker",
    definition: "A model that reads the question and one passage together and scores how well they fit. It is too slow for every passage, so it only sorts the best few again (reranking).",
  },
  "top-k": {
    group: "search",
    name: "Keep the best few",
    term: "top k",
    definition: "The first k of a ranking, where k is how many you ask for. In RAG, those are the passages that the chat model gets to read.",
  },
  "query-rewriting": {
    group: "search",
    name: "Restate a follow-up",
    term: "query rewriting",
    definition: "Writing a follow-up question out in full, so that it can be searched for without the questions before it.",
  },
  "query-expansion": {
    group: "search",
    name: "Reword the question",
    term: "query expansion",
    definition: "Searching for several wordings of one question and merging what they find. It is off by default.",
  },
  "multi-query": {
    group: "search",
    name: "Other wordings",
    term: "multi-query",
    definition: "The same question in other words, written by the chat model. Each wording is searched for by its words and by its meaning, as the question itself is.",
  },
  hyde: {
    group: "search",
    name: "Imagined answer",
    term: "hypothetical document embeddings (HyDE)",
    short: "HyDE",
    definition: "An answer the chat model makes up, used only to search by meaning for real passages like it. It is never shown as an answer.",
  },
  cache: {
    group: "search",
    name: "Kept results",
    term: "cache",
    definition: "Search results kept for a while, so that the same question does not have to be searched for again. It is off by default.",
  },

  // ---- Answers ---- //
  "chat-model": {
    group: "answers",
    name: "Chat model",
    term: "large language model (LLM)",
    short: "LLM",
    definition: "A model that writes text, one piece at a time. Here it writes the answers and restates follow-ups; the admin chooses which one.",
  },
  prompt: {
    group: "answers",
    name: "The prompt",
    term: "prompt",
    definition: "Exactly what the chat model is given to read: instructions, the numbered passages, and the question.",
  },
  generation: {
    group: "answers",
    name: "Answer",
    term: "generation",
    definition: "The chat model writing the answer from the prompt.",
  },
  citation: {
    group: "answers",
    name: "Number in an answer",
    term: "citation",
    definition: "The number of the passage a statement comes from. The chat model puts it there and can be wrong, so press it and check.",
  },
  hallucination: {
    group: "answers",
    name: "Made-up statement",
    term: "hallucination",
    definition: "Something a chat model states that nothing it was given supports. Answering from passages makes this rarer and easier to notice, but does not rule it out.",
  },
  temperature: {
    group: "answers",
    name: "Room for chance",
    term: "temperature",
    definition: "How much chance there is in the words a chat model picks; at 0 it picks the likeliest each time. Answers are asked for at 0.7 from some providers, Ollama among them; the others are left to use their own.",
  },
  "max-tokens": {
    group: "answers",
    name: "Longest answer",
    term: "max tokens",
    definition: "The most tokens a chat model may write: 512 here through Ollama, and more through an online provider, where thinking uses some of them. An answer that reaches the limit stops early, and the page says so.",
  },
  stream: {
    group: "answers",
    name: "Sent word by word",
    term: "streaming",
    definition: "The answer arrives piece by piece while the model is still writing it, so you can start reading at once. Without this, all of it would arrive together when the model is finished.",
  },
  "reasoning-effort": {
    group: "answers",
    name: "How hard it thinks first",
    term: "reasoning effort",
    definition: "How much a model should think before it writes, if it is one that does. OpenAI and Anthropic are asked for “low”, because answering from a few passages should take little thought and you wait less.",
  },
  "include-usage": {
    group: "answers",
    name: "Counts its tokens",
    term: "include_usage",
    definition: "Asks the provider to say at the end how many tokens the model read and wrote, which the step “Answer” then shows. Only OpenAI has to be asked for this; the others say it anyway.",
  },
  fallbacks: {
    group: "answers",
    name: "Another model if it declines",
    term: "fallbacks",
    definition: "If a safety check at the provider stops the chosen model, another of its models may answer instead. Only Anthropic is sent this, and it picks the model; the step “Answer” says which one wrote the answer.",
  },

  // ---- Indexes ---- //
  "vector-index": {
    group: "indexes",
    name: "Index",
    term: "vector index",
    definition: "Something built from the vectors that spares a search from comparing the question with every one of them in full. In return it can miss some.",
  },
  "nearest-neighbors": {
    group: "indexes",
    name: "The nearest vectors",
    term: "nearest neighbors",
    definition: "The stored vectors most similar to the question’s vector.",
  },
  "ground-truth": {
    group: "indexes",
    name: "The true nearest",
    term: "ground truth",
    definition: "The k nearest vectors as the exact scan finds them: it compares all, so it misses none. Recall counts how many of these an index found.",
  },
  ann: {
    group: "indexes",
    name: "Nearly exact search",
    term: "approximate nearest neighbor search (ANN)",
    short: "ANN",
    definition: "Finding most of the nearest vectors, with less work or less memory than it takes to find them all. Every kind of index here does this, except the exact scan.",
  },
  flat: index("flat"),
  ivf: index("ivf"),
  trees: index("trees"),
  imi: index("imi"),
  ivfhnsw: index("ivfhnsw"),
  hnsw: index("hnsw"),
  sq: index("sq"),
  pq: index("pq"),
  opq: index("opq"),
  lsh: index("lsh"),
  ivfpq: index("ivfpq"),
  hnswpq: index("hnswpq"),
  opqivfpq: index("opqivfpq"),
  custom: index("custom"),
  cell: {
    group: "indexes",
    name: "Cell",
    term: "inverted list",
    definition: "One of the groups the vectors are sorted into. A vector goes into the cell whose center it is most similar to; in Two-part clusters, every pair of centers is a cell.",
  },
  centroid: {
    group: "indexes",
    name: "Center",
    term: "centroid",
    definition: "The middle of the vectors in a cell. A search compares the question with the centers first, to pick the cells to look into.",
  },
  "k-means": {
    group: "indexes",
    name: "Finding the centers",
    term: "k-means",
    definition: "Start with some centers and give every vector to the nearest one. Then move each center to the middle of its vectors, and repeat.",
  },
  leaf: {
    group: "indexes",
    name: "Leaf",
    term: "leaf node",
    definition: "A small group of vectors that a tree does not cut any further. A search compares the question with every vector in the leaves it opens.",
  },
  hyperplane: {
    group: "indexes",
    name: "Plane",
    term: "hyperplane",
    definition: "A straight cut through all the vectors, however many numbers they have. Each vector lies on one side of it: Trees sorts by that, and Signatures keeps it as a bit.",
  },
  layer: {
    group: "indexes",
    name: "Layer",
    term: "layer",
    definition: "One level of the graph. The bottom layer holds every vector and each layer above holds fewer, so that a search gets near the question in a few moves.",
  },
  quantization: {
    group: "indexes",
    name: "Short form",
    term: "quantization",
    definition: "What is kept in place of a vector’s full numbers to save memory: rounded numbers, a code or a row of bits. A score worked out from it is an estimate.",
  },
  codebook: {
    group: "indexes",
    name: "Codebook",
    term: "codebook",
    definition: "A numbered list of typical parts, learned from the stored vectors. Each part of a vector has a codebook of its own.",
  },
  code: {
    group: "indexes",
    name: "Code",
    term: "code",
    definition: "What Compressed stores in place of a vector: for each part, the number of the closest typical part in its codebook.",
  },
  adc: {
    group: "indexes",
    name: "Full question, short codes",
    term: "asymmetric distance computation (ADC)",
    short: "ADC",
    definition: "Scoring the codes of the stored vectors against the full vector of the question, which is not compressed. The lab’s compressed indexes do this.",
  },
  pca: {
    group: "indexes",
    name: "Fewer numbers",
    term: "principal component analysis (PCA)",
    short: "PCA",
    definition: "Keeps only what a vector has along the directions in which the vectors differ most, such as 128 numbers of 384. The map is drawn in this way too, with two numbers.",
  },
  residual: {
    group: "indexes",
    name: "Difference from the center",
    term: "residual",
    definition: "What is left of a vector after its cell’s center is subtracted. Clusters + compressed stores a code for this difference.",
  },
  training: {
    group: "indexes",
    name: "Learning from the vectors",
    term: "training",
    definition: "Working out from the vectors what an index needs before it can store them: centers, codebooks, a turn or a scale. The exact scan, the graph and signatures do without it.",
  },
  nlist: setting("nlist"),
  nprobe: setting("nprobe"),
  M: setting("M"),
  efConstruction: setting("efConstruction"),
  efSearch: setting("efSearch"),
  m: setting("m"),
  nbits: setting("nbits"),
  rerank: setting("rerank"),
  n_trees: setting("n_trees", "How many trees"),
  leaf_size: setting("leaf_size"),
  search_k: setting("search_k"),
  imi_bits: setting("imi_bits"),
  quantizer_M: setting("quantizer_M"),
  quantizer_efSearch: setting("quantizer_efSearch"),
  sq_bits: setting("sq_bits"),
  opq_iters: setting("opq_iters"),
  lsh_bits: setting("lsh_bits"),
  pca_d: setting("pca_d"),
  seed: {
    group: "indexes",
    name: "Seed",
    term: "random seed",
    definition: "The number that fixes every random choice in a build. The same vectors, settings and seed give the same index.",
  },
  map: {
    group: "indexes",
    name: "The map",
    term: "PCA projection",
    short: "PCA",
    definition: "The passages as dots, placed by the two directions in which their vectors differ most. The other directions do not show, so dots can look closer than they are.",
  },
  faiss: {
    group: "indexes",
    name: "FAISS",
    term: "FAISS",
    definition: "An open-source library from Meta for searching vectors. A full server builds its own indexes with it; those in the lab are written for this site.",
  },
  "factory-string": {
    group: "indexes",
    name: "As FAISS writes it",
    term: "factory string",
    definition: "One line that tells FAISS what to build, such as “IVF32,Flat”: 32 cells that hold full vectors. The function that reads it is called index_factory.",
  },

  // ---- Measuring ---- //
  benchmark: {
    group: "measures",
    name: "Benchmark",
    term: "benchmark",
    definition: "Running the same questions through several indexes and comparing what each found and how long it took.",
  },
  recall: measure("recall"),
  ndcg: {
    group: "measures",
    name: "Order of the results",
    term: "normalized discounted cumulative gain (NDCG)",
    short: "NDCG",
    definition: "How close an index comes to the order of the exact scan. A nearer passage counts for more, and for more still the higher it stands; 1 means the same order.",
  },
  mrr: {
    group: "measures",
    name: "Place of the nearest",
    term: "mean reciprocal rank (MRR)",
    short: "MRR",
    definition: "1 divided by the place where the index put the true nearest passage, averaged over the questions. 1 means it always came first, and a question where the index missed it counts as 0.",
  },
  time: measure("time"),
  p95: {
    group: "measures",
    name: "Time for the slow ones",
    term: "95th percentile (p95)",
    short: "p95",
    definition: "95 in 100 questions took no longer than this. It shows the slow questions, which the time per question hides.",
  },
  questionsPerSecond: measure("questionsPerSecond", "QPS"),
  build: measure("build"),
  size: measure("size"),
  compared: measure("compared"),
  synthetic: {
    group: "measures",
    name: "Made-up data",
    term: "synthetic data",
    definition: "Vectors a program makes at random for the stress test. No text stands behind them, and results on them say nothing about your files.",
  },
} satisfies Record<string, GlossaryEntry>;

export type GlossaryId = keyof typeof entries;

/** Every entry by its id, in the order to show them within a group. */
export const GLOSSARY: Readonly<Record<GlossaryId, GlossaryEntry>> = entries;
