/*
 * How a search or an answer was made, step by step. A server only sends this when it is
 * asked to (`return_steps`), as part of the answer, and keeps none of it: after a reload
 * the steps are gone, and seeing them again means searching or asking again.
 *
 * Every step is always there. One that did not run has `ran: false`, a reason and empty lists.
 */

import type { PackedRows } from "./lab";

/** Why a step did not run. */
export type NotRun =
  /** It is off in this server's settings. */
  | "switched_off"
  /** This server does not have the model it needs. */
  | "not_installed"
  /** There is no earlier question to restate it from (always so for a search). */
  | "first_question"
  /** None is chosen. */
  | "no_chat_model"
  /** One is chosen, but it cannot be used right now. */
  | "chat_model_not_in_use"
  /** It is not offered from where this request comes. */
  | "not_offered_here"
  /** There is no file this person may search, or none among the ones chosen. */
  | "nothing_to_read"
  /** The searches found no passage, so there was nothing to go on with. */
  | "nothing_found"
  /** The chat model could not be asked at all; `answer.message` says why. */
  | "not_sent"
  /** The pipeline does without it. Said only of a question that went through one. */
  | "not_chosen";

export interface Step {
  ran: boolean;
  reason: NotRun | null;
}

/** A passage as the steps show it. */
export interface StepPassage {
  doc_id: string | null;
  document_name: string | null;
  /** Its place in the file, from 0. */
  chunk_index: number | null;
  page_number: number | null;
  /** At most its first 2,000 characters, and fewer where all the steps together would come to more than 2 MB. */
  text: string;
  /** How long it is in full, which tells whether `text` was cut. */
  chars: number;
  /** As in `RetrievalResult`. There only when it is so. */
  begins_mid_word?: boolean;
}

/** One message to a chat model, as sent. */
export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
  /** How long it was, when `content` is only its beginning. */
  chars?: number;
}

// ---- 1. The question as searched ------------------------------------- //

/** A follow-up, made to stand on its own. */
export interface RestatedStep extends Step {
  /** "previous_question": the model's rewrite could not be used, so the previous question was put in front. */
  method: "chat_model" | "previous_question" | null;
  /** Why the model's rewrite was not used. */
  problem: "model_failed" | "no_usable_question" | "no_call_left" | null;
  model: string | null;
  messages: Message[];
  /** What the model wrote back, word for word; null if it failed. */
  reply: string | null;
  latency_ms?: number | null;
}

/** Query expansion: other phrasings, and made-up answers that are only searched with. */
export interface RewordedStep extends Step {
  /** Which worked: "multi_query" (other phrasings), "hyde" (an imagined answer). */
  methods: string[];
  model: string | null;
  /** Every phrasing searched for; the first is the question itself, tidied up. */
  phrasings: string[];
  imagined_answers: string[];
  /** Methods that failed, such as "hyde: timeout". */
  errors: string[];
  latency_ms?: number | null;
}

export interface QuestionStep {
  /** As the person typed it. */
  asked: string;
  /** What was searched for: `asked`, or a follow-up restated on its own. */
  searched: string;
  restated: RestatedStep;
  reworded: RewordedStep;
}

// ---- 2 and 3. The two searches --------------------------------------- //

/** A passage in a ranking. `rank` counts from 1. */
export interface Ranked {
  chunk_id: string;
  rank: number;
  score: number;
}

/** What one search found for one text, best first. */
export interface RankedList {
  /** "bm25:original", "vector:original"; with rewording also "bm25:variant_1", "vector:variant_1", "vector:hyde_0". Of the second search of a mode "vector:round_2", "vector:round_2_variant_1", and so on: no two are the same. */
  label: string;
  /** The text it searched with. */
  query: string;
  passages: Ranked[];
  latency_ms?: number | null;
}

/** Word search (BM25). A score is 0 or more, with no upper end. It can run and find nothing: no word in common. */
export interface WordSearchStep extends Step {
  /** The most passages each list may hold. */
  candidates: number;
  /** One for each phrasing; exactly one when rewording is off. */
  lists: RankedList[];
}

/** The question as the vector that the passages were compared with. `unpack(question_vector, 1)` reads it, as it does what `embed` answers. */
export interface QuestionVector extends PackedRows {
  /** What it was made from: the question as it was searched for first, not its other wordings. */
  text: string;
}

/** Meaning search (vectors). A score is the similarity: 1 is the same direction, 0 is unrelated. */
export interface MeaningSearchStep extends Step {
  candidates: number;
  /** The embedding model. */
  model: string;
  /** "scan": compared with the vector of every passage this person may read. "index": the vector store's own index was asked. */
  method: "scan" | "index" | null;
  /** The named index that was asked, if it was one. */
  index_name: string | null;
  /** Null when the step did not run. Missing in the example of the home page, which has it beside the steps. */
  question_vector?: QuestionVector | null;
  /** One for each phrasing and each imagined answer. */
  lists: RankedList[];
  /** Files it passed over, because another embedding model made their vectors. Only there when there are any. */
  left_out?: number;
}

// ---- 4 to 6. The merge, the second reading, what was sent on --------- //

/** `score` is the sum of 1 / (rrf_k + rank) over `ranks`. */
export interface Merged extends Ranked {
  /** Its rank in each list it was in, by the list's label. */
  ranks: Record<string, number>;
}

/** Reciprocal rank fusion. */
export interface MergeStep extends Step {
  /** Only there when a mode searched more than once. Of which search this is, by its number among the `rounds`, from 1: the last that found something. */
  of_search?: number;
  rrf_k: number;
  /** Every merged passage, best first. */
  passages: Merged[];
  /** The first `kept` went on. */
  kept: number;
  latency_ms?: number | null;
}

/** The reranker. */
export interface SecondReadingStep extends Step {
  /** As in `MergeStep`. */
  of_search?: number;
  /** Named even when it is switched off. */
  model: string | null;
  /** The question it read each passage with. */
  query: string | null;
  /** Every passage it read, best first: of very many merged ones the first 200. A score can be negative: compare within one question only. */
  passages: Ranked[];
  /** The first `kept` were sent on. */
  kept: number;
  latency_ms?: number | null;
  /** Why the chat model did not sort them, in a sentence. Only there through a pipeline that has it do so, with the reason "not_sent" or, where the step ran, for a later search of a mode. */
  problem?: string;
}

export interface SentOnStep extends Step {
  /** How many were asked for. */
  k: number;
  /** In order: rank 1 is what an answer cites as "[1]". The same passages as the results or the sources. */
  passages: Array<{ chunk_id: string; rank: number }>;
}

// ---- Only through a pipeline ------------------------------------------- //

interface StepOfAPipeline {
  ran: boolean;
  reason: NotRun | null;
}

/** A setting of the pipeline that did something, by its path ("searching.only.kinds"), and to how many passages. */
export interface DidSomething {
  setting: string;
  count: number;
}

/** Which passages were searched at all. */
export interface NarrowedStep extends StepOfAPipeline {
  by: DidSomething[];
  /** So many of the `of` that this person may read. */
  searched: number | null;
  of: number | null;
  /** Files that the pipeline has no passages of yet, so that they were not searched. Only there when there are any. */
  not_made?: number;
}

/** What became of the best passages before they were sent. */
export interface ChosenStep extends StepOfAPipeline {
  by: DidSomething[];
  /** Of all that was sent. */
  characters: number;
  /** In the order of the prompt. "large": the piece it was cut from went in its place. */
  passages: Array<{ chunk_id: string; rank: number; sent: "passage" | "large" | "neighbours"; chars: number }>;
}

/** The searches of a mode, one after the other. */
export interface RoundsStep extends StepOfAPipeline {
  mode: string | null;
  rounds: Array<{ question: string; why: string; new: number }>;
  /** To the chat model. */
  calls: number;
  /**
   * "calls", "seconds": it had used all it may. "no_fit": a reply did not fit its form. "not_now": the chat model had no call
   * left for now. "failed": it gave none. In each case the answer is written from what had been found.
   */
  stopped: "done" | "calls" | "seconds" | "no_fit" | "not_now" | "failed" | null;
  latency_ms?: number | null;
}

// ---- 7 and 8. The prompt and the answer ------------------------------ //

export interface PromptStep extends Step {
  /** "groq" */
  provider: string | null;
  /** "Groq" */
  provider_label: string | null;
  model: string | null;
  /** Every message, exactly as sent, in order. A very long one comes as its beginning. */
  messages: Message[];
  /** What else went along, by the provider's own names. Never a key or an address. */
  settings: Record<string, unknown>;
}

export interface AnswerStep extends Step {
  /** "cut_short": it ran out of room. "declined": a safety check stopped it. "empty": it wrote nothing. "failed": the provider could not be reached, refused, or broke off. */
  ended: "complete" | "cut_short" | "declined" | "empty" | "failed" | null;
  /** What went wrong, in words for a person, when it was declined, empty or failed. */
  message: string | null;
  /** The provider's own word: "stop", "length", "end_turn". */
  stop_reason: string | null;
  /** The model the provider says wrote it; null if it does not say. */
  model: string | null;
  /** Null when the provider reports none. */
  tokens: {
    prompt: number | null;
    /** What it wrote, its thinking included. */
    answer: number | null;
    /** Of those, spent on thinking first; null when not reported apart. */
    thinking: number | null;
  } | null;
}

// ---- All of them ------------------------------------------------------ //

/** The steps of a search. */
export interface SearchSteps {
  /** "withheld": this person is not told how long each step took, and there is no `*_ms` anywhere in here. */
  timings: "exact" | "withheld";
  total_latency_ms?: number | null;
  question: QuestionStep;
  word_search: WordSearchStep;
  meaning_search: MeaningSearchStep;
  merge: MergeStep;
  second_reading: SecondReadingStep;
  sent_on: SentOnStep;
  narrowed?: NarrowedStep;
  chosen?: ChosenStep;
  rounds?: RoundsStep;
  /** Every passage a list above names, by its chunk_id. */
  passages: Record<string, StepPassage>;
}

/** The steps of an answer. */
export interface AnswerSteps extends SearchSteps {
  prompt: PromptStep;
  answer: AnswerStep;
}

// ---- As a streamed answer brings them --------------------------------- //

/** Up to three of these come with a streamed answer: the search, then the prompt, then how the answer ended. */
export interface StepsSseEvent {
  type: "steps";
  request_id: string;
  steps: Partial<AnswerSteps>;
}

/** The steps of an answer as far as they have come. `answer` never comes when the person presses Stop. */
export type StepsSoFar = SearchSteps & Partial<Pick<AnswerSteps, "prompt" | "answer">>;

/** The next piece put with the ones before it. Null until the search, which comes first and whole, is in. */
export function addSteps(soFar: StepsSoFar | null, piece: Partial<AnswerSteps>): StepsSoFar | null {
  const all = { ...soFar, ...piece };
  return hasSearch(all) ? all : null;
}

const hasSearch = (steps: Partial<AnswerSteps>): steps is StepsSoFar => steps.sent_on !== undefined && steps.passages !== undefined;
