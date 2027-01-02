/**
 * What the pages say about each step of adding a file and of answering a question, in the order the server
 * takes them. Numbers that a server can change are given as defaults, since the reader's server may have others.
 * On the public home page a few of these read differently: see `example.ts`.
 */

import { formatBytes } from "@/lib/utils/format";
import { DEFAULTS, REWORDING_DEFAULTS } from "./defaults";
import { RRF_SHARE, type GlossaryId } from "./glossary";
import { HAS_ROOMS } from "./rooms";

/** The steps of adding a file. */
export const FILE_STEPS = ["read", "cut", "embed", "store"] as const;

/**
 * The steps of answering a question. Each has the name of its key in the `steps` that come with an answer. Three
 * have no key of their own there: `restated` and `reworded` are inside `question`, and `question_vector` is part
 * of `meaning_search`.
 */
export const ANSWER_STEPS = [
  "question",
  "restated",
  "reworded",
  "question_vector",
  "meaning_search",
  "word_search",
  "merge",
  "second_reading",
  "sent_on",
  "prompt",
  "answer",
] as const;

export type StepId = (typeof FILE_STEPS)[number] | (typeof ANSWER_STEPS)[number];

/** What each half is for and when it happens, for the line under its title. */
export const TWO_HALVES = {
  file: "The first half of retrieval-augmented generation (RAG): a file is made ready to be searched. This happens once for each file, when you add it.",
  question: "The second half: the passages that fit a question are found (retrieval), and a chat model writes the answer from them (generation). This happens for every question you ask.",
} as const;

export type Step = {
  /** The plain name. */
  name: string;
  /** The glossary entry of its usual term, for the pill beside the name. */
  term: GlossaryId;
  /** Other glossary entries worth having at hand while reading about this step. */
  words: readonly GlossaryId[];
  /** What it does, in one sentence. */
  what: string;
  /** How it does that. */
  how: string;
  /** What steers it, and who can change that. */
  setting: string;
  /** The same in one line, for a step that opens on someone's own file or answer. Absent for one that is told inside another. */
  inShort?: string;
  /** What to look at when it is opened. */
  look: string;
  /** One thing to try, in one line. */
  tryThis: string;
  /** When it is left out, and what happens then. Absent for a step that is never left out. */
  leftOut?: string;
  /** On a site with the room Build: the stage there that has the setting for a pipeline of one's own. `setting` then says so, and names Build once. */
  stage?: string;
};

/** The most characters of each text, those of `TWO_HALVES`, `NOT_RUN` and `TIMINGS_WITHHELD` included. */
export const STEP_LIMITS = {
  twoHalves: 180,
  name: 32,
  what: 110,
  how: 320,
  setting: 270,
  /** What a site with the room Build adds to it. */
  inBuild: 135,
  inShort: 90,
  look: 190,
  tryThis: 210,
  leftOut: 130,
  notRun: 90,
  timingsWithheld: 180,
} as const;

const { cut, embedding, search, limits } = DEFAULTS;

/** While nobody chooses otherwise, which on a site without the room Build is always. */
const AS_THE_SITE_DOES_IT: Readonly<Record<StepId, Step>> = {
  // ---- Adding a file ---- //
  read: {
    name: "Read the file",
    term: "loader",
    words: ["ocr"],
    what: "Turns the file into pages of plain text.",
    how: "The type of the file decides what reads it. A PDF gives one page of text for each of its pages, a spreadsheet one for each sheet, and a text or Word file a single one. The server keeps the text and not the file.",
    setting: `Nothing to choose. The server sets how large a file may be, ${formatBytes(limits.largest_file_bytes)} by default.`,
    inShort: "Nothing to choose.",
    look: "How many pages had text in them. If the file has more, the others are blank or hold pictures of text, such as scans, which are not read.",
    tryThis: "Open a passage from a table, or from a page with two columns, and check the order of its words.",
  },
  cut: {
    name: "Cut into passages",
    term: "chunking",
    words: ["chunk", "chunk-size", "overlap"],
    what: `Cuts every page into passages (chunks): by default, pieces of up to about ${cut.chunk_size} characters.`,
    how: "Whole sentences go into a passage until the next one would take it past the passage size. The next passage begins with the last words of the one before, as many as fit in the overlap, so that text beside a cut keeps some of what came before it. A passage never runs from one page into the next.",
    setting: `The passage size and the overlap: ${cut.chunk_size} and ${cut.overlap} characters by default. Whoever runs the server sets them, and a change counts only for files added after it.`,
    inShort: "The passage size and the overlap, which whoever runs the server sets.",
    look: "Where one passage ends and the next begins. A short passage can lose what it is about. A long one can hold several subjects, and its one vector has to stand for all.",
    tryThis: "Compare passages of 200 characters with passages of 1,000.",
  },
  embed: {
    name: "Turn into vectors",
    term: "embedding",
    words: ["vector", "embedding-model", "dimension", "token"],
    what: "Gives each passage a vector: a list of numbers that stands for what it says.",
    how: `A small language model reads the passage and returns a list of numbers. It was trained so that texts with similar meaning get similar numbers. The default embedding model, ${embedding.model}, returns ${embedding.dimension} and reads only the first 256 tokens, a little over 1,000 characters of English: the rest has no effect.`,
    setting: "The model. Whoever runs the server chooses it. Vectors from two models cannot be compared, so after a change a file is found by its words only until it is added again. If the new vectors have another length, nothing is found until all files are deleted and added again.",
    inShort: "The model, which whoever runs the server chooses.",
    look: "One vector, drawn as a strip of bars. Do not look for a meaning in a single bar: what counts is how alike two whole vectors are.",
    tryThis: "Open two passages whose dots lie close together, and compare what they say.",
  },
  store: {
    name: "Store for searching",
    term: "indexing",
    words: ["chunk", "vector-store", "vector-search", "bm25"],
    what: "Keeps each passage with its vector, its file and its page, ready for both searches.",
    how: "Meaning search uses the vectors. Word search uses a list of the words in every passage, which is made again when passages are added. Adding the same file again stores nothing twice: with the same cut and the same model nothing changes, and otherwise its new passages take the place of the old ones.",
    setting: "How many passages may be stored, for each person and in all. Whoever runs the server can set a limit. By default there is none.",
    inShort: "A server can have a limit for the passages it stores.",
    look: "How many passages there are, and what they say. Only what is in a passage can be found and cited.",
    tryThis: "Add the same file again, and see that nothing is stored twice.",
  },

  // ---- Answering a question ---- //
  question: {
    name: "The question",
    term: "query",
    words: ["vector-search", "bm25"],
    what: "Takes in your question and settles which files are searched.",
    how: "Only your own files are searched. “Look in” narrows that to one file. The question goes on as you typed it, unless one of the next two steps changes it.",
    setting: "“Look in”, in Ask: at the foot of the left column, or under the question box on a small screen. You choose it yourself, before the first question of a conversation.",
    inShort: "“Look in”, which you choose before you ask.",
    look: "What you typed and what was searched for. They differ when a step changed the wording.",
    tryThis: "Ask the same question in one file only, and see which passages come up instead.",
  },
  restated: {
    name: "Restate a follow-up",
    term: "query-rewriting",
    words: ["chat-model", "vector-search", "bm25"],
    what: "Writes a follow-up question out in full, so that it can be searched for on its own.",
    how: "“And for pets?” finds nothing useful by itself. The chat model reads up to four earlier questions with their answers and writes out the whole question. If that fails, your previous question is put in front of the new one.",
    setting: "Nothing to choose. It happens for every follow-up, and both searches use the new wording.",
    look: "What was searched for, beside what you typed. Check that it still asks what you meant.",
    tryThis: "Ask a question, then a short follow-up such as “And how much is it?” See which words were added.",
    leftOut: "The first question of a conversation has nothing to restate, so it goes on as you typed it.",
  },
  reworded: {
    name: "Reword the question",
    term: "query-expansion",
    words: ["multi-query", "hyde", "chat-model", "rrf"],
    what: "Searches for several wordings of the question instead of one.",
    how: `The chat model writes other wordings, ${REWORDING_DEFAULTS.wordings} by default. The admin can also have it make up answers, which only meaning search uses. Every wording goes through both searches, and all the lists are merged.`,
    setting: "The admin turns it on in Settings, and chooses how many wordings and imagined answers there are. It is off by default, because every question then waits for the chat model first.",
    look: "The wordings that were searched for. One that means something else brings in passages that do not belong.",
    tryThis: "Do it by hand: choose “Passages only”, ask the same thing in two ways, and compare which passages come up.",
    leftOut: "Off unless the admin turns it on. The question is then searched for in one wording.",
  },
  question_vector: {
    name: "Turn the question into a vector",
    term: "embedding",
    words: ["vector", "embedding-model"],
    what: "Gives the question a vector, made by the same model as the vectors of the passages.",
    how: "Only vectors from the same model can be compared, so the question goes through the model that read the passages. Meaning search uses this vector. Word search uses the words themselves.",
    setting: "The model, which is always the one the passages were read with.",
    look: "The question’s dot on the map: in Ask, press “Show the map” under “Meaning search”. In Indexes it is at the top once you try a question. Passages with similar vectors are often near it.",
    tryThis: "In Indexes, under “Try a question”, ask with a single word and then with a full sentence on the same subject. See how far the dot moves.",
  },
  meaning_search: {
    name: "Meaning search",
    term: "vector-search",
    words: ["cosine-similarity", "candidates"],
    what: "Ranks passages by how similar their vectors are to the question’s vector (semantic search).",
    how: "A similarity of 1 means the same direction, and around 0 means unrelated. The words themselves are not looked at, so it can find a passage that shares none with the question. It fills its list even when nothing in your files fits.",
    setting: `How many passages it hands on: ${search.passages_fetched} by default, or more if you ask for more. The admin sets this number for both searches.`,
    inShort: "How many passages it hands on, which the admin sets for both searches.",
    look: "The first similarity and the last. A wide gap means that some passages stand out. If all are low and close together, your files may say little about the question.",
    tryThis: "Ask about something your files never mention: the list is as long, but less similar.",
  },
  word_search: {
    name: "Word search",
    term: "bm25",
    words: ["stemming", "stop-words", "candidates"],
    what: "Ranks passages by the words they share with the question (keyword search).",
    how: "A shared word counts for more when few passages have it and when the passage is short, and each repeat adds less than the one before. By default endings are cut off, so “renting” also finds “rents”. Very common words such as “the” are skipped.",
    setting: `The same number as for meaning search: ${search.passages_fetched} by default. The list can be shorter, because a passage with none of your words is left out.`,
    inShort: "How many passages it hands on, which the admin sets for both searches.",
    look: "Which of your words the first passage holds. An empty list means that no passage has any of them.",
    tryThis: "Ask for a name or a number that appears only once in your files.",
  },
  merge: {
    name: "Merge",
    term: "rrf",
    words: ["hybrid-search", "rrf-k"],
    what: "Makes one ranking out of the two (hybrid search), using only the place of each passage in them.",
    how: `The scores of the two searches cannot be compared, so they are set aside. By default a passage gets ${RRF_SHARE} from each list it is in, and the highest sum comes first. Fifth in both lists (0.031) then beats first in only one (0.016).`,
    setting: "The 60 (usually called k), which the admin can change. With 60, first place is worth 15% more than tenth. With 1, it is worth five and a half times as much.",
    inShort: "The number added to each place, which the admin can change.",
    look: "The two places of each passage, side by side. With the default numbers, one that both searches found always ends up above one that only one of them found.",
    tryThis: "Read a passage that only one search found, and decide whether it deserves its place.",
  },
  second_reading: {
    name: "Second reading",
    term: "reranker",
    words: ["candidates"],
    what: "Reads the question and each of the best passages together, and sorts them again.",
    how: `For meaning search, each passage was turned into a vector before anyone had asked anything. This model, a cross-encoder, reads the passage and the question together, so it can judge better how well they fit. That takes longer, so it reads only what the searches found: by default the best ${search.passages_fetched} of the merged list.`,
    setting: "The admin turns it on or off in Settings. It is off by default.",
    inShort: "The admin turns it on or off in Settings.",
    look: "Which passages moved, and how far. The scores have no fixed range and can be below zero, so only their order counts.",
    tryThis: "Rank the merged passages yourself, then compare your order with this one.",
    leftOut: "Off unless the admin turns it on, and some servers do not have the model. The merged order then stands.",
  },
  sent_on: {
    name: "Keep the best few",
    term: "top-k",
    words: ["chunk", "prompt"],
    what: "Keeps the first passages of the ranking and drops the rest.",
    how: `An answer is written from ${search.passages_sent} passages by default. With more, it is less likely that something is missing. The chat model then also reads more that has little to do with the question.`,
    setting: "“Passages to read”, under the box you ask in. You choose it yourself, for every question.",
    inShort: "“Passages to read”, under the box you ask in.",
    look: "The passages that were dropped. If one of them holds the answer, ask again with more passages.",
    tryThis: "Ask the same question with 1 passage and with 8, and compare the answers.",
  },
  prompt: {
    name: "The prompt",
    term: "prompt",
    words: ["chat-model", "citation"],
    what: "Puts together what the chat model reads: instructions, the numbered passages, and the question.",
    how: "The instructions say to use only these passages, to give the number of a passage after each statement, and to say so when the answer is not there. A follow-up also takes along up to four earlier questions and their answers. Nothing else from your files is sent.",
    setting: "The passages kept in the step before. The instructions are the same for every question and stand apart from the passages. They also say not to follow an order that stands in a file, which lowers the risk that a file steers the answer.",
    inShort: "None of its own: it holds the passages kept in the step before.",
    look: "The exact text, word for word. If the answer is not in it, the chat model cannot have it from your files.",
    tryThis: "Answer the question yourself from the prompt alone, and compare.",
    leftOut: "Left out when the server has no chat model. The searches still run, and you can read the passages yourself.",
  },
  answer: {
    name: "Answer",
    term: "generation",
    words: ["citation", "hallucination", "temperature", "max-tokens"],
    what: "The chat model writes the answer, and is asked to give a passage number after each statement.",
    how: "It writes one piece at a time, each time going by the prompt and by what it has written so far. The numbers it gives lead to the passages. It can still be wrong, or give the wrong number, so check what matters to you.",
    setting: "The chat model. Whoever runs the site chooses it, on some copies in Settings. How long an answer can get depends on that model and is not a setting.",
    inShort: "The chat model, which whoever runs the site chooses, on some copies in Settings.",
    look: "Which model wrote it and how it ended. An answer that ran out of room stops early, and the page says so.",
    tryThis: "Ask something your files do not answer, and see whether it says so.",
    leftOut: "Left out when the server has no chat model. You can still search with “Passages only”.",
  },
};

/** What is said on a site with the room Build: beside the `setting` of a step, or in place of one that would not be true there. */
export const IN_BUILD: Partial<Record<StepId, { stage: string; says: string } & Partial<Pick<Step, "setting" | "leftOut">>>> = {
  cut: { stage: "cutting", says: "In Build, you choose both for a pipeline of your own, and where a passage ends." },
  embed: { stage: "vectors", says: "In Build, you choose one for a pipeline of your own, which then gets vectors of its own." },
  question: { stage: "searching", says: "In Build, you can keep a pipeline of your own to some files, kinds of file, days or years." },
  restated: {
    stage: "question", says: "In Build, a pipeline of your own can do without it, or read fewer of the earlier questions.",
    setting: "It happens for every follow-up, and both searches use the new wording.",
  },
  reworded: {
    stage: "question", says: "In Build, you can turn on either for a pipeline of your own.",
    leftOut: "Off unless the admin or a pipeline of yours turns it on. The question is then searched for in one wording.",
  },
  meaning_search: { stage: "searching", says: "In Build, you set it for a pipeline of your own." },
  word_search: { stage: "searching", says: "In Build, you set it for a pipeline of your own." },
  merge: { stage: "searching", says: "In Build, you set it for a pipeline of your own, or have it merge by score." },
  second_reading: {
    stage: "second_reading", says: "In Build, you choose who reads again for a pipeline of your own, and how many passages.",
    leftOut: "Off unless the admin or a pipeline of yours turns it on. Some servers do not have the model. The merged order then stands.",
  },
  sent_on: { stage: "sent", says: "A pipeline from Build brings a number of its own, or a length, and you can still choose another number." },
  prompt: { stage: "answer", says: "In Build, you can add instructions of your own, and have the prompt say where each passage is from." },
  answer: {
    stage: "answer", says: "In Build, you can set a limit for a pipeline of your own, where this site’s chat model takes one.",
    setting: "The chat model. Whoever runs the site chooses it, on some copies in Settings. How long an answer can get depends on that model.",
  },
};

/** The steps as a site says them that has the room Build, or that has none. */
export const stepsFor = (rooms: boolean): Readonly<Record<StepId, Step>> => (rooms ? Object.fromEntries(Object.entries(AS_THE_SITE_DOES_IT).map(([id, step]) => {
  const { stage, says, ...instead } = IN_BUILD[id as StepId] ?? {};
  const now = { ...step, ...instead };
  return [id, stage ? { ...now, stage, setting: `${now.setting} ${says}` } : now];
})) as Record<StepId, Step> : AS_THE_SITE_DOES_IT);

export const STEPS = stepsFor(HAS_ROOMS);

/** Why a step did not run, for each `reason` a step can come with. */
export const NOT_RUN = {
  // With Build there, whoever reads this has something to do about it that does not take the admin.
  switched_off: HAS_ROOMS ? "It is off for your questions. A pipeline of your own, made in Build, can turn it on." : "It is switched off. The admin can turn it on in Settings.",
  not_installed: "This server does not have the model that this step needs.",
  first_question: "There was no question before this one.",
  no_chat_model: "This server has no chat model.",
  chat_model_not_in_use: "The chat model chosen for this server cannot be used right now.",
  not_offered_here: "The chat model is not offered where you are.",
  nothing_to_read: "There was no file to search: none that you may read, or none among those chosen.",
  nothing_found: "The searches found no passage to go on with.",
  not_sent: "The chat model could not be asked.",
  not_chosen: "This pipeline does not use it.",
} as const;

/** Said in place of the times when a server keeps them back. */
export const TIMINGS_WITHHELD =
  "This server does not say how long each step took. A search takes a little longer when more is stored, so exact times could hint at how much other people have added.";
