/**
 * What the Build room says of every stage, option and setting of a pipeline: the plain name first, then the usual term, then
 * two sentences on what it does. The ids are those of content/pipelines/options.json, which the server writes;
 * tests/unit/pipelineWords.test.ts fails for one without words.
 *
 * What an option costs in calls to the chat model is not said here, because options.json counts it.
 */

import type { FindingSlug } from "@/lib/learn/findings";
import type { InTheCourse } from "@/lib/learn/inTheCourse";
import { formatNumber, plural } from "@/lib/utils/format";
import { MODES, NAMES, ONLY_NAMES } from "./names";

/** What can be tried before a pipeline is saved, and how. */
export type Trial =
  /** One question, searched for now and with the change. */
  | "question"
  /** The beginning of a file, with its cuts. */
  | "cut"
  /** Pairs of passages that say nearly the same, and then one question. */
  | "copies"
  /** Nothing: `why` says what to do instead. */
  | "none";

export interface StageWords {
  name: string;
  term: string;
  /** What happens there, in one sentence. */
  what: string;
  /** The place in How it works that explains it. */
  chapter: InTheCourse;
  /** The Finding that put it to the test. */
  measured?: FindingSlug;
  trial: Trial;
  /** Of a trial, what it does not show. With "none": why there is nothing to try. */
  why?: string;
}

/** In the order of `STAGES`. */
export const STAGE_WORDS: Readonly<Record<string, StageWords>> = {
  cleaning: {
    name: "Cleaning the text", term: "pre-processing", trial: "cut", chapter: { slug: "ingestion", section: { id: "cleaning", title: "Cleaning the text: normalization" } },
    what: "What is put right in the text of a file before it is cut into passages.",
  },
  facts: {
    name: "Facts about a file", term: "metadata", trial: "none", chapter: { slug: "ingestion", section: { id: "metadata", title: "Facts about a file: metadata" } },
    what: "What is known of a file and of a passage beside its text.",
    why: "The facts are used by the stage “Searching”, where you can keep a search to some files. Try it there.",
  },
  changed_file: {
    name: "When a file changes", term: "re-indexing", trial: "none", chapter: { slug: "ingestion", section: { id: "changes", title: "When a file changes: re-indexing" } },
    what: "What becomes of the earlier version when you add a file again and its text has changed.",
    why: "This is about adding a file, so there is no question to try it with.",
  },
  cutting: {
    name: "Cutting into passages", term: "chunking", chapter: { slug: "chunking" }, measured: "chunk-size", trial: "cut",
    what: "How the text of a file is divided. Searches look for passages, and answers cite them.",
  },
  vectors: {
    name: "Turning into vectors", term: "embedding", chapter: { slug: "embeddings" }, trial: "none",
    what: "Which model turns each passage into the numbers that the search by meaning compares.",
    why: "Every passage needs a new vector before anything can be found with another model. Save the pipeline and make its passages, then ask through it.",
  },
  copies: {
    name: "The same text twice", term: "de-duplication", trial: "copies", chapter: { slug: "ingestion", section: { id: "twice", title: "The same text twice: de-duplication" } },
    what: "What to do with passages that say the same, or nearly.",
  },
  question: {
    name: "The question", term: "query transformation", chapter: { slug: "query-rewriting" }, trial: "question",
    what: "What is done with your question before anything is searched for.",
    why: "A follow-up needs a question before it, so restating one can only be tried in Ask, once the pipeline is saved.",
  },
  searching: {
    name: "Searching", term: "retrieval", chapter: { slug: "search" }, measured: "rank-fusion", trial: "question",
    what: "How passages are found for a question, and among which files.",
  },
  second_reading: {
    name: "Second reading", term: "reranking", chapter: { slug: "reranking", section: { id: "second-reader", title: "A second reader: the cross-encoder" } }, measured: "second-reading", trial: "question",
    what: "Whether the best passages are read once more, together with the question, and sorted again.",
  },
  sent: {
    name: "What is sent", term: "context", measured: "how-many-passages", trial: "question", chapter: { slug: "reranking" },
    what: "Which of the found passages the chat model gets to read, and in what order.",
  },
  answer: {
    name: "The answer", term: "generation", chapter: { slug: "answers" }, trial: "none",
    what: "What the chat model is told, and how it writes.",
    why: "A trial here only searches, and writes no answer. Save the pipeline, then ask through it.",
  },
  steps: {
    name: "Several steps", term: "advanced modes", trial: "question", chapter: { slug: "advanced-rag" },
    what: "Whether a question is searched for once, or in more than one step.",
  },
};

export interface OptionWords {
  name: string;
  /** What it is usually called. */
  term?: string;
  /** What it does, in two sentences or three. */
  what: string;
  /** What it costs beside calls to the chat model. */
  costs?: string;
}

/** A way to work on a question, by its shared name, with what else there is to say of it. */
const mode = (id: string, more: string): OptionWords => { const { name, term, does } = MODES[id]; return { name, term, what: `${does} ${more}` }; };

export const OPTION_WORDS: Readonly<Record<string, OptionWords>> = {
  // ---- Cleaning ---- //
  "cleaning.tidy": {
    name: "Tidy the text", term: "normalization",
    what: "Brings each character to one form, makes single spaces, and joins words that a line end broke. A search then does not miss a word because it was written in another way.",
  },
  "cleaning.repeated_lines": {
    name: "Drop repeated lines", term: "boilerplate removal",
    what: "Leaves out lines that stand on most pages of a file, such as a header or a page number. They would otherwise be in many passages and make them look alike. It needs at least three pages.",
  },
  "cleaning.column_names": {
    name: "Repeat the column names", term: "table linearization",
    what: "Writes the name of the column before each value of a table. A row can then be understood without the first line of the table.",
    costs: "Rows get longer, so a table can come to more passages.",
  },
  "cleaning.hide": {
    name: "Hide personal details", term: "PII redaction",
    what: "Replaces the e-mail addresses, phone numbers and card numbers it recognizes in the passages of this pipeline. It goes by patterns and misses many, so do not rely on it. The text of your file is kept as it was read, and searches without this pipeline still find them.",
  },

  // ---- Facts ---- //
  "facts.from_the_file": {
    name: "From the file", term: "document metadata",
    what: "Keeps the title, the author and the date that come with a file, what kind of file it is, and when you added it. A search can then be kept to some files only.",
  },
  "facts.in_the_text": {
    name: "Found in the text", term: "metadata extraction",
    what: "Looks for the years that each passage names. A search can then be kept to the passages that name one of them, such as 2024.",
  },

  // ---- A file that changes ---- //
  "changed_file.replace": {
    name: "Replace the old one", term: "incremental re-indexing",
    what: "The new file takes the place of the earlier one of the same name. Only the passages that changed are made anew.",
  },
  "changed_file.keep_both": {
    name: "Keep both",
    what: "The changed file is added beside the earlier one. Both are searched until you delete one of them in Files.",
  },

  // ---- Cutting ---- //
  "cutting.length": {
    name: "By length", term: "fixed-size chunking",
    what: "Cuts after a set number of characters, wherever that is. Simple and even, but it breaks sentences.",
  },
  "cutting.sentences": {
    name: "Whole sentences", term: "sentence splitting",
    what: "Fills a passage with whole sentences until the next one would not fit. No sentence is broken unless it is longer than a passage.",
  },
  "cutting.breaks": {
    name: "At the largest break", term: "recursive chunking",
    what: "Cuts between paragraphs where it can, then between lines, then between words. Passages tend to follow the writer’s own order.",
  },
  "cutting.headings": {
    name: "By headings", term: "structure-aware chunking",
    what: "Makes each section a passage, and cuts long ones further. It needs a file with headings.",
  },
  "cutting.meaning": {
    name: "Where the subject changes", term: "semantic chunking",
    what: "Turns each sentence into a vector, and cuts where what comes next is unusually unlike what came before. It can help with long texts without headings, and it has not been shown to help every time.",
    costs: "Every sentence needs a vector of its own first, before those of the passages.",
  },
  "cutting.large": {
    ...NAMES["cutting.large"],
    what: "Searches small passages, which are precise, and sends the larger piece that each belongs to. The chat model then reads the lines around the match.",
    costs: "The chat model reads more with each question.",
  },

  // ---- Vectors ---- //
  "vectors.minilm": {
    name: "MiniLM", term: "all-MiniLM-L6-v2",
    what: "A small model that gives 384 numbers for each passage and reads its first 256 word pieces, about 1,000 characters. It was made for English.",
  },
  "vectors.bge_small": {
    name: "bge-small", term: "bge-small-en-v1.5",
    what: "Also gives 384 numbers, but reads about twice as far into a passage. It was made for English too.",
    costs: "Its vectors take longer to make than those of MiniLM.",
  },
  "vectors.any_other": {
    name: "Another model", term: "sentence-transformers",
    what: "Any model that the library sentence-transformers can load, by its name. One made for many languages is the usual reason.",
  },
  "vectors.name_in_front": {
    name: "The file’s name in front", term: "contextual chunk headers",
    what: "Has the model read the name of the file before each passage. The vector of “It ends after two years” then also holds what ends.",
    costs: "The model reads only the beginning of a long passage, and the name takes some of that room.",
  },
  "vectors.heading_in_front": {
    name: "The headings in front", term: "contextual chunk headers",
    what: "Has the model read the headings that a passage stands under before the passage itself. It does nothing for a file without headings.",
    costs: "The model reads only the beginning of a long passage, and the headings take some of that room.",
  },

  // ---- Copies ---- //
  "copies.exact": {
    ...NAMES["copies.exact"],
    what: "Searches a text once, even if it stands in two places. An answer can then cite only one of them.",
  },
  "copies.near": {
    ...NAMES["copies.near"],
    what: "Finds passages that share most of their words and searches only one of them. Several that are nearly equal then no longer fill the prompt. Passages with different numbers in them are never taken for copies.",
  },

  // ---- The question ---- //
  "question.follow_up": {
    name: "Restate a follow-up", term: "query rewriting",
    what: "Writes “And for pets?” out as a full question before it is searched for. Without it, a follow-up is searched for just as it stands.",
  },
  "question.clean_up": {
    name: "Clean it up", term: "query normalization",
    what: "Drops filler words and brings dates to one form. It works by rules, so nothing is guessed. It knows the filler words and months of English.",
  },
  "question.abbreviations": {
    name: "Your own abbreviations", term: "synonym list",
    what: "Writes abbreviations out in full, by a list that you keep here. A question with “PTO” in it can then find “paid time off”: the full words are added at its end. PTO is found only in capitals, so write pto to find both.",
  },
  "question.route_by_rules": {
    ...NAMES["question.route_by_rules"],
    what: "Tells from the wording of the question whether to search at all: a greeting needs no search. A question that names a file, such as lease.pdf or “the lease file”, is searched for in that file alone.",
  },
  "question.route_by_model": {
    name: "By the chat model", term: "LLM routing",
    what: "The chat model says whether the question needs a search. A greeting needs none.",
  },
  "question.wordings": {
    name: "Other wordings", term: "multi-query",
    what: "The chat model asks your question in other words, and all of them are searched for. It helps when files use other words than you do, and it can stray.",
  },
  "question.imagined": {
    name: "An imagined answer", term: "HyDE",
    what: "The chat model makes up an answer, and the search looks for real passages like it. The made-up text is never shown as an answer.",
  },
  "question.wider": {
    name: "The wider question too", term: "step-back prompting",
    what: "Also searches for the general matter behind your question. Useful when a detail only makes sense with its background.",
  },
  "question.parts": {
    name: "Split it", term: "query decomposition",
    what: "Turns “compare A and B” into a question for each, and searches for all of them. Useful when no single passage holds the answer.",
  },

  // ---- Searching ---- //
  "searching.words": {
    name: "By words", term: "BM25",
    what: "Finds passages that use the words of the question. Good for names, numbers and exact terms.",
  },
  "searching.meaning": {
    name: "By meaning", term: "vector search",
    what: "Finds passages that say something similar in other words. It always finds something, even when nothing fits.",
  },
  "searching.both": {
    name: "Both", term: "hybrid search",
    what: "Runs both searches and merges what they find. You do not have to know which of them suits your files.",
  },
  "searching.by_place": {
    name: "Merge by place", term: "reciprocal rank fusion (RRF)",
    what: "Looks only at how high a passage stands in each list, and rewards those that stand high in both. The scores of the two searches need not be alike.",
  },
  "searching.by_score": {
    ...NAMES["searching.by_score"],
    what: "Brings both scores to one scale and adds them, with a weight you choose. It takes a few test questions to set the weight well.",
  },

  // ---- Second reading ---- //
  "second_reading.reader": {
    name: "A second reader", term: "cross-encoder",
    what: "A small model reads your question together with each of the best passages and sorts them again. It is too slow for every passage, so it only gets the best few.",
    costs: "Each search takes longer, and the more passages it reads, the longer.",
  },
  "second_reading.small_reader": {
    name: "A smaller second reader", term: "TinyBERT cross-encoder",
    what: "Does the same with a much smaller model. It takes less time, and how much it finds has not been measured here yet.",
    costs: "Each search takes a little longer.",
  },
  "second_reading.chat_model": {
    name: "The chat model sorts them", term: "LLM reranking",
    what: "The chat model gets the best passages as a numbered list and returns them in order. All of those passages go into that call, the first 1,000 characters of each.",
  },

  // ---- What is sent ---- //
  "sent.count": {
    name: "A number of passages", term: "top k",
    what: "Sends the best few. More passages hold the answer more often and make a longer prompt.",
  },
  "sent.characters": {
    ...NAMES["sent.characters"],
    what: "Fills the prompt up to a length instead of a number. That is the fair way to compare small passages with large ones.",
  },
  "sent.nothing_below": {
    ...NAMES["sent.nothing_below"],
    what: "Leaves out passages that are too unlike the question. If none is left, none is sent. The right limit depends on your files, so try a question that they cannot answer too.",
  },
  "sent.variety": {
    ...NAMES["sent.variety"],
    what: "Prefers a passage that adds something to one that repeats. Good for wide questions, bad when one fact matters.",
  },
  "sent.neighbours": {
    ...NAMES["sent.neighbours"],
    what: "Adds the passages before and after each match. The chat model then sees what came before and what follows.",
    costs: "The chat model reads more with each question.",
  },
  "sent.order": {
    ...NAMES["sent.order"],
    what: "How the passages stand in the prompt. Chat models tend to overlook the middle of a long one.",
  },

  // ---- The answer ---- //
  "answer.instructions": {
    name: "Your own instructions", term: "custom instructions",
    what: "Tells the chat model something more with each question, such as “Answer in two sentences”. The rules on sources and on orders inside files stay as they are.",
  },
  "answer.helpful": {
    name: "Helpful", term: "ungrounded answers",
    what: "The answer may add what the chat model knows by itself, marked as such. What it adds has no source you can check.",
  },
  "answer.say_where_from": {
    name: "Say where it is from", term: "source metadata",
    what: "Gives the chat model the file, the page and the date of each passage. It can then name the newer of two that disagree.",
    costs: "The chat model reads a few words more for each passage.",
  },

  // ---- Several steps ---- //
  "steps.straight": {
    name: "Straight", term: "2-step RAG",
    what: "Searches once and answers once. Start here, and measure before you add anything.",
  },
  "steps.files_first": mode("files_first", "Meant for many files on different matters."),
  "steps.names": mode("names", "It tells names by their capital letters, so it works badly for German and not at all for scripts without capitals."),
  "steps.look_again": mode("look_again", "If that fails too, it says so."),
  "steps.step_by_step": mode("step_by_step", "Meant for questions that need two facts in a row."),
  "steps.model_decides": mode("model_decides", "The most flexible way, and the hardest to predict."),
};

/** What a choice is called when it is none of the options: nothing is done at that stage, or what is always done. */
export const OTHERWISE: Readonly<Record<string, OptionWords & { value: unknown }>> = {
  "question.route": { value: "off", name: "Always search", what: "Every question is searched for, in all of your files." },
  "second_reading.by": { value: "off", name: "Off", what: "The order that the search gave them stands." },
  "answer.strict": {
    value: true, name: "Strict", term: "grounded answers",
    what: "Answers from the passages alone, and otherwise says that the answer is not there.",
  },
};

/** What a person chooses there, for a group of which one is always chosen. By the setting that holds the choice. */
export const ASKS: Readonly<Record<string, string>> = {
  "cutting.by": "Where should a passage end?",
  "vectors.model": "Which model should make the vectors?",
  "question.route": "Should every question be searched for?",
  "searching.by": "How should passages be found?",
  "searching.merge": "How should the two lists become one?",
  "second_reading.by": "Who should read the best passages again?",
  "sent.count": "How much should the chat model read?",
  "answer.strict": "What may the answer hold?",
  "steps.mode": "How should a question be worked on?",
};

export interface SettingWords {
  label: string;
  /** What it is usually called. */
  term?: string;
  /** What moving it trades, in one line. */
  what?: string;
  /** How a value reads. */
  says?: (value: number) => string;
  /** From one value to the next. */
  step?: number;
  /** The least that means something, where 0 in the pipeline stands for "off". */
  from?: number;
  choices?: Readonly<Record<string, string>>;
  /** What has to be known of the value that it stands at, if anything. */
  mind?: (value: number) => string | null;
  /** Of a setting that not every chat model takes: why it is not there, on a server whose chat model does not. */
  without?: string;
}

const percent = (n: number) => `${n}%`;
const ofOne = (n: number) => `${Math.round(n * 100)}%`;
const characters = (n: number) => plural(n, "character");
const passages = (n: number) => plural(n, "passage");
const decimals = (n: number) => n.toFixed(2);

export const SETTING_WORDS: Readonly<Record<string, SettingWords>> = {
  "cleaning.tidy": { label: "Tidy the text" },
  "cleaning.repeated_lines": { label: "Counts as repeated", what: "On how many of the pages of a file a line has to stand. A lower share drops more lines.", says: (n) => `over ${n}% of pages`, step: 5 },
  "cleaning.column_names": { label: "Repeat the column names" },
  "cleaning.hide": { label: "What to hide", choices: { email: "E-mail addresses", phone: "Phone numbers", card: "Card numbers" } },

  "cutting.by": { label: "Where a passage ends" },
  "cutting.size": { label: "Passage size", term: "chunk size", what: "Small passages are precise. Large ones keep more of what stands around the answer.", says: characters, step: 50 },
  "cutting.overlap": { label: "Overlap", term: "chunk overlap", what: "How much of the end of one passage is repeated at the start of the next.", says: characters, step: 5 },
  "cutting.deepest_heading": { label: "Smallest heading that begins a passage", term: "heading level", what: "Headings below it stay inside a passage.", says: (n) => `level ${n}` },
  "cutting.jump": { label: "How large a jump must be to cut", term: "breakpoint percentile", what: "At 95, it cuts at the largest 5 in 100 of the jumps between sentences. A lower number cuts more often.", says: formatNumber },
  "cutting.large": { label: "Search small, send large" },
  "cutting.large.size": { label: "Size of the larger piece", term: "parent chunk size", says: characters, step: 100 },
  "cutting.large.swap": { label: "Send the larger piece", choices: { most: "When most of it was found", always: "Always" } },

  "vectors.model": { label: "Name of the model", term: "model id" },
  "vectors.in_front": { label: "What the model reads before a passage", choices: { name: "The file’s name", heading: "The headings" } },

  "copies.exact": { label: "Exact copies" },
  "copies.near": { label: "Counts as a copy from", term: "similarity", what: "How many of their words two passages have to share.", says: (n) => `${n}% alike` },

  "question.follow_up_turns": { label: "How far back it reads", what: "How many of the earlier questions and answers it gets.", says: (n) => plural(n, "question"), from: 1 },
  "question.clean_up": { label: "Clean it up" },
  "question.abbreviations": { label: "Abbreviations", what: "One on each line, with an equals sign: PTO = paid time off" },
  "question.wordings": { label: "How many wordings", says: (n) => plural(n, "wording"), from: 1 },
  "question.imagined": { label: "How many imagined answers", says: (n) => plural(n, "answer"), from: 1 },
  "question.wider": { label: "The wider question too" },
  "question.parts": { label: "How many parts at most", says: (n) => plural(n, "part"), from: 2 },
  "question.route": { label: "Whether every question is searched for" },

  "searching.by": { label: "How passages are found" },
  "searching.shortlist": { label: "Passages each search brings", term: "candidates", what: "How many go on to the next step. More of them give a rare find a chance.", says: passages, step: 5 },
  "searching.merge": { label: "How the two lists become one" },
  "searching.constant": { label: "Merging constant", term: "RRF k", what: "A smaller number makes the first places count for more.", says: formatNumber },
  "searching.meaning_weight": { label: "Weight of the search by meaning", term: "alpha", what: "The rest is the weight of the search by words.", says: ofOne, step: 0.05 },
  "searching.scale": { label: "How the scores are made comparable", term: "score normalization", choices: { range: "Smallest to largest", spread: "By their spread" } },
  "searching.k1": { label: "How much repeating a word counts", term: "k1", what: "A higher number gives more to a passage that uses a word many times.", says: decimals, step: 0.1 },
  "searching.b": { label: "How much length counts", term: "b", what: "A higher number holds long passages back more.", says: decimals, step: 0.05 },
  "searching.only.documents": { label: ONLY_NAMES["searching.only.documents"] },
  "searching.only.kinds": {
    label: ONLY_NAMES["searching.only.kinds"],
    choices: { pdf: "PDF", docx: "Word", xlsx: "Excel", csv: "CSV and TSV", json: "JSON", markdown: "Notes (Markdown)", text: "Plain text", sqlite: "SQLite", image_ocr: "Images" },
  },
  "searching.only.labels": { label: ONLY_NAMES["searching.only.labels"] },
  "searching.only.added_after": { label: ONLY_NAMES["searching.only.added_after"] },
  "searching.only.names_year": { label: ONLY_NAMES["searching.only.names_year"] },

  "second_reading.by": { label: "Who reads them again" },
  "second_reading.reads": { label: "Passages it reads", term: "rerank depth", what: "So many of the best that the search found. The others are left out.", says: passages, step: 5 },

  "sent.count": { label: "Passages sent", term: "top k", says: passages },
  "sent.characters": { label: "Text sent, at most", term: "context budget", says: characters, step: 500 },
  "sent.nothing_below": { label: "Least similarity to the question", term: "similarity threshold", what: "1 is the same direction, and around 0 the two have nothing to do with each other.", says: decimals, step: 0.05 },
  "sent.variety": { label: "Fit with the question", term: "lambda", what: "The lower, the more a passage has to differ from those before it. At 100% only the fit counts.", says: ofOne, step: 0.05 },
  "sent.variety_among": { label: "Chosen among the best", says: passages, step: 5 },
  "sent.neighbours": { label: "Neighbors on each side", says: passages, from: 1 },
  "sent.order": { label: "Order in the prompt", what: "With “Both ends” the best passages stand first and last.", choices: { best_first: "Best first", both_ends: "Both ends", as_in_the_file: "As in the file" } },

  "answer.strict": { label: "What the answer may hold" },
  "answer.say_where_from": { label: "Say where it is from" },
  "answer.add": { label: "Your own instructions", term: "custom instructions", what: "Leave it empty to add nothing." },
  "answer.temperature": { label: "Room for chance", term: "temperature", what: "At 0 the model picks the likeliest word each time. For answers from files, low is steadier.", says: decimals, step: 0.05, without: "The chat model of this server takes no such setting." },
  "answer.max_tokens": {
    label: "Longest answer", term: "max tokens", what: "An answer that reaches the limit stops there.", says: (n) => plural(n, "word piece"), step: 64,
    without: "The chat model of this server always gets more room than can be chosen here, since it may think before it writes.",
  },

  "steps.mode": { label: "How a question is worked on" },
  "steps.files": { label: "Files it keeps to", says: (n) => plural(n, "file") },
  "steps.hops": { label: "How far it follows a name", term: "hops", says: (n) => plural(n, "step") },
  "steps.good_enough": {
    label: "Good enough from", term: "relevance threshold", says: decimals, step: 0.05,
    what: "How near the nearest passage has to be to the question, for the search to count as good. 1 would say the same; at 0 every search that finds something is good enough.",
    // As the server says it (`ANY_IS_GOOD` in src/pipelines/store.py), which is only asked now and then.
    mind: (n) => (n <= 0 ? "With 0 every search that finds something counts as good, so it looks again only where nothing was found." : null),
  },
  "steps.rounds": { label: "How often it may search on", term: "max iterations", says: (n) => plural(n, "time") },
};

/** What a switch sets when it is turned on, where the pipeline holds a number or a list in its place. */
export const TURNED_ON: Readonly<Record<string, unknown>> = {
  "cleaning.repeated_lines": 60,
  "cleaning.hide": ["email", "phone", "card"],
  "cutting.large": { size: 1500, swap: "most" },
  "copies.near": 90,
  "question.follow_up_turns": 4,
  "question.wordings": 3,
  "question.imagined": 1,
  "question.parts": 3,
  "sent.characters": 3000,
  "sent.nothing_below": 0.2,
  "sent.variety": 0.7,
  "sent.neighbours": 1,
};

/** Options that go to the chat model together, in one call for all of them (`_REPHRASE` in src/pipelines/registry.py). */
export const ONE_CALL: readonly string[] = ["question.route_by_model", "question.wordings", "question.imagined", "question.wider", "question.parts"];

/** Why an option cannot be chosen, in the words the server has for it (`problems` in src/pipelines/registry.py). */
export const NOT_HERE = {
  /** The hosted site does not have it. */
  hosted: "This site does not have it. A copy on your own computer does.",
  /** It is planned, and its code is not on this server. */
  yet: "This choice is not there yet.",
} as const;

/** Beside a setting whose range is narrower here. */
export const upTo = (most: string): string => `This site goes up to ${most}. A copy on your own computer goes further.`;
