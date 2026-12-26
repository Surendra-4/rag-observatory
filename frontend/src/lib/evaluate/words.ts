/**
 * What the Evaluate room says of every metric: the plain name first, then the usual term, what it is, and what it does not say.
 * The ids are those of content/pipelines/options.json, which the server writes; tests/unit/evaluateWords.test.ts fails for one
 * without words.
 *
 * No metric is called better than another, and no value good or bad: no source gives a value above which a pipeline is good.
 */

import { METRICS, type Metric } from "@/content/pipelines";
import type { InTheCourse } from "@/lib/learn/inTheCourse";
import { formatShare } from "@/lib/utils/format";
import type { Unit } from "./values";

export interface MetricWords {
  name: string;
  /** What it is usually called. */
  term: string;
  /** Two sentences, or three. `k`: how many passages from the top count. */
  what: (k: number) => string;
  /** Goes on from "It does not say", or stands as sentences of its own. */
  doesNotSay: (k: number) => string;
  /** The same name elsewhere, and another sum. */
  elsewhere?: string;
  unit: Unit;
  /** Of one question it is only yes or no, and the share is one of the questions. */
  yesOrNo?: true;
}

/** The length of the prompt that "Found within a prompt" fills, in characters, as the server measures it. */
export const PROMPT_CHARS = METRICS.find(({ id }) => id === "within_a_prompt")!.characters!;

const first = (k: number) => (k === 1 ? "the first passage" : `the first ${k} passages`);
const always = (text: string) => () => text;

/** How the server tells whether an answer declines: src/evaluation/written.py. */
const BY_ITS_WORDS = "It is told by the words of the answer, by rules for English, so it can be wrong.";

export const METRIC_WORDS: Readonly<Record<string, MetricWords>> = {
  // ---- The search, against the marked words ---- //
  hit: {
    name: "Found at all", term: "hit rate", unit: "share", yesOrNo: true,
    what: (k) => `Whether at least one right passage is among ${first(k)}. Over all questions it is the share for which something right was found.`,
    doesNotSay: always("How much was found: one mark of five counts as much as all five."),
  },
  recall: {
    name: "How much was found", term: "recall@K", unit: "share",
    what: (k) => `The marks that ${first(k)} ${k === 1 ? "holds" : "hold"}, as a share of all marks of the question. It counts when an answer needs several facts.`,
    doesNotSay: always("What else came with them, and in which order. Large passages hold more marks by their size alone, so “Found within a prompt” is always measured beside it. It is not the recall of the Indexes room, which counts nearest vectors and not right passages."),
  },
  within_a_prompt: {
    name: "Found within a prompt", term: "recall at a character budget", unit: "share",
    what: always(`As “How much was found”, but passages are taken in their order until ${PROMPT_CHARS.toLocaleString("en-US")} characters are full, and the last one is cut off there. So small and large passages get the same room.`),
    doesNotSay: always("What this pipeline really sends, which can be more or less than that."),
  },
  precision: {
    name: "How much of it is right", term: "precision@K", unit: "share",
    what: (k) => `The right ones among ${first(k)}, divided by ${k}. If fewer came back, the missing places count as wrong.`,
    doesNotSay: (k) => `Whether something is missing. If one passage holds everything that is right, this cannot pass 1 ÷ ${k}: ${formatShare(1 / k)} is then all there is to reach.`,
  },
  f1: {
    name: "Both in one", term: "F1@K", unit: "score",
    what: always("“How much was found” and “How much of it is right” in one number: twice their product, divided by their sum. It is high only if both are."),
    doesNotSay: always("Which of the two is low, so read it beside them."),
  },
  prompt_precision: {
    name: "How much of the prompt is needed", term: "token precision", unit: "share",
    what: always("The marked characters that were sent to the chat model, as a share of all that were sent. White space is not counted."),
    doesNotSay: always("That a low value is a fault. Most of a passage is what stands around the answer, so this is always low. It is for holding two pipelines against each other, not against 100%."),
  },
  prompt_iou: {
    name: "How far prompt and marks overlap", term: "intersection over union (IoU)", unit: "share",
    what: always("The marked characters that were sent, divided by all that were sent or marked. It falls when much else is sent, and also when marked words are missing."),
    doesNotSay: always("Which of the two it was. Most of a passage is what stands around the answer, so this too is always low."),
  },
  mrr: {
    name: "Place of the first right one", term: "mean reciprocal rank (MRR)", unit: "score",
    what: (k) => `1 divided by the place of the first right passage: 1 for the first place, 0.5 for the second, and 0 if none is among ${first(k)}. The average over the questions is the MRR.`,
    doesNotSay: always("Anything about the right passages after the first. An average of 0.5 can mean “always second”, or “half of them first and the others not at all”, so look at the places too."),
  },
  map: {
    name: "Places of all right ones", term: "mean average precision (MAP)", unit: "score",
    what: always("For each mark that was found, the share of right passages from the top down to its place. These are added up and divided by the number of all marks."),
    doesNotSay: always("Whether marks are missing or stand far down: both lower it. It also takes every mark as equally important."),
  },
  ndcg: {
    name: "Order, by how much each helps", term: "NDCG@K", unit: "score",
    what: always("Each mark gives its degree (3 answers it, 2 helps, 1 touches it) to the first passage that holds it, and less the further down that stands. The sum is divided by that of the best order there could be."),
    doesNotSay: always("How much was found: one mark missing and all marks far down can give the same value. It rests on the degrees, which are your own judgment."),
    elsewhere: "Some tools take 2 to the power of the degree, less 1, in place of the degree. The same order then has another number: 0.61 in the textbook’s example, where it is 0.58 here.",
  },

  // ---- The answer, without a judge ---- //
  similarity: {
    name: "Says the same, in vectors", term: "semantic similarity", unit: "score",
    what: always("How nearly the vectors of the answer and of your right answer point the same way: their cosine. At 1 they point exactly the same way."),
    doesNotSay: always("Whether the answer is right. “Is allowed” and “is not allowed” lie close together. The scale depends on the model that makes the vectors, so compare only within one."),
  },
  exact_match: {
    name: "The same words", term: "exact match", unit: "share", yesOrNo: true,
    what: always("Whether the answer and your right answer are equal. Capital letters, punctuation, “a”, “an” and “the”, and the numbers of cited passages are not looked at."),
    doesNotSay: always("Anything about an answer in whole sentences, which is hardly ever word for word the right one. It is for short facts: a name, a date, a number."),
  },
  word_f1: {
    name: "Shared words", term: "word F1", unit: "score",
    what: always("The words that stand in both answers, counted twice and divided by the words of the two together. Both are tidied as for “The same words”."),
    doesNotSay: always("Whether the answer is right: a “not” too many costs one word. A long answer loses, even if all it adds is true."),
  },
  citations_present: {
    name: "Names a source", term: "citations present", unit: "share", yesOrNo: true,
    what: always("Whether the answer cites at least one of the passages it was given. One that says the files do not have the answer needs none, and is left out."),
    doesNotSay: always("Whether the cited passage supports the answer. That takes a judge: see “Backed by their sources”."),
  },
  declined_rightly: {
    name: "Declines when it should", term: "abstention", unit: "share", yesOrNo: true,
    what: always("Of the questions you marked “not in my files”, the share where the answer says so. Other questions are left out. " + BY_ITS_WORDS),
    doesNotSay: always("Anything alone: a pipeline that always declines has 100% here. Read it beside “Declines when it should not”."),
  },
  declined_wrongly: {
    name: "Declines when it should not", term: "wrong abstention", unit: "share", yesOrNo: true,
    what: always("Of the questions that your files do answer, the share where the answer says they do not. Lower means that fewer were declined. " + BY_ITS_WORDS),
    doesNotSay: always("Whether the search or the chat model was at fault. With the right passage missing, declining is what the chat model is asked to do."),
  },

  // ---- The answer and its passages, judged ---- //
  faithfulness: {
    name: "Kept to the passages", term: "faithfulness, groundedness", unit: "share",
    what: always("The judge splits the answer into statements. This is the share of them that the passages support."),
    doesNotSay: always("Whether the answer is true: one that follows a wrong file has 100%. An answer without a statement in it, such as “I don’t know”, has no value at all."),
    elsewhere: "Some tools count every statement that the passages do not contradict, and come to a higher number for the same answer.",
  },
  answer_correctness: {
    name: "Agrees with the right answer", term: "answer correctness", unit: "score",
    what: always("The judge sorts the statements of both answers: in both, only in the given one, only in yours. Those in both are divided by themselves and half of all the others."),
    doesNotSay: always("Whether what differs is wrong. An answer that is longer than yours loses, even if all it adds is true."),
    elsewhere: "RAGAS calls this factual correctness. Its answer correctness mixes in the similarity of the vectors for a quarter.",
  },
  citation_recall: {
    name: "Backed by their sources", term: "citation recall", unit: "share",
    what: always("The statements of the answer that are fully supported by the passages cited for them, as a share of all its statements."),
    doesNotSay: always("Whether every citation is needed. That is “Citations that are needed”."),
  },
  citation_precision: {
    name: "Citations that are needed", term: "citation precision", unit: "share",
    what: always("The citations that support their statement, alone or together with the others cited for it, as a share of all citations. One that adds nothing counts as wrong, and so do all citations of a statement that is not supported."),
    doesNotSay: always("Whether something is said without a source. That is “Backed by their sources”."),
  },
  answer_relevancy: {
    name: "Answers what was asked", term: "answer relevancy", unit: "score",
    what: always("The judge writes three questions that the answer would fit, and this is how alike their vectors are to the one of your question. An evasive answer has 0."),
    doesNotSay: always("Whether the answer is right. A correct “that is not in your files” has 0 too, so read it beside “Declines when it should”. The scale depends on the model that makes the vectors."),
    elsewhere: "Other tools count the statements that fit the question. The same answer can then have another number.",
  },
  context_recall: {
    name: "The right answer is covered", term: "context recall", unit: "share",
    what: always("The judge splits your right answer into statements. This is the share of them that the passages support, whatever the chat model made of it."),
    doesNotSay: always("Whether the answer that was given is right. It is not “How much was found” either, which counts the words you marked."),
  },
  context_precision: {
    name: "Useful passages first", term: "context precision", unit: "score",
    what: always("The judge says of each passage that was sent whether it helps to answer. At the place of each useful one, the share of useful passages so far is taken, and these are averaged."),
    doesNotSay: always("How many useless passages follow, or what is missing: one useful passage in first place gives 1, whatever comes after it. Read it beside “The right answer is covered”."),
  },
  names_covered: {
    name: "Names are covered", term: "context entity recall", unit: "share",
    what: always("The names, places, dates and numbers of your right answer that also stand in the passages, as a share of all of them."),
    doesNotSay: always("What is said of them. They are compared letter by letter, so “J. Smith” does not match “John Smith”."),
  },
  noise: {
    name: "Misled by passages", term: "noise sensitivity", unit: "share",
    what: always("The statements that your right answer does not support but a passage does, as a share of all statements of the answer. Lower means that fewer were taken from a misleading passage."),
    doesNotSay: always("Anything about wrong statements that no passage supports. Those count in “Kept to the passages”."),
  },

  // ---- What it takes ---- //
  time_to_find: {
    name: "Time to find", term: "search latency", unit: "time",
    what: always("How long everything takes before the answer is written: the question’s vector, the searches, the merge and a second reading, if there is one."),
    doesNotSay: always("How long it takes on another machine, or with more files. One question tells little, so look at the middle one and at the slowest."),
  },
  time_to_answer: {
    name: "Time to the whole answer", term: "latency", unit: "time",
    what: always("All stages together, the writing included. Most of it is the chat model’s."),
    doesNotSay: always("When the first word was there, which is what a person waits for. It also changes with how busy the provider of the chat model is."),
  },
  tokens: {
    name: "What was read and written", term: "tokens", unit: "count",
    what: always("How many tokens the chat model read and wrote for a question, as its provider counted them. A token is a short word, or a part of a longer one."),
    doesNotSay: always("What they cost: those that are written usually cost more than those that are read."),
  },
  cost: {
    name: "Cost", term: "estimated cost", unit: "money",
    what: always("The tokens read and the tokens written, each times the list price of the model, in US dollars. A model whose price is not known has none."),
    doesNotSay: always("What was paid. It is an estimate from the list prices of one day, and a free plan costs nothing."),
  },
};

export interface MetricGroup {
  id: "start" | "search" | "answer" | "judged";
  title: string;
  metrics: readonly string[];
}

/** As the room shows them: first what asks the chat model nothing, last what asks it most. */
export const GROUPS: readonly MetricGroup[] = [
  { id: "start", title: "To start with", metrics: ["hit", "recall", "within_a_prompt", "mrr", "time_to_find", "tokens", "cost"] },
  { id: "search", title: "More on the search", metrics: ["precision", "f1", "map", "ndcg", "prompt_precision", "prompt_iou"] },
  { id: "answer", title: "The answer", metrics: ["exact_match", "word_f1", "similarity", "citations_present", "declined_rightly", "declined_wrongly", "time_to_answer"] },
  { id: "judged", title: "The answer, judged", metrics: ["faithfulness", "answer_correctness", "citation_recall", "citation_precision", "answer_relevancy", "context_recall", "context_precision", "names_covered", "noise"] },
];

const BY_ID = new Map(METRICS.map((metric) => [metric.id, metric]));
export const metricOf = (id: string): Metric | undefined => BY_ID.get(id);

/** One that a newer server has and this page does not know is named by its id. */
export const wordsOf = (id: string): MetricWords => METRIC_WORDS[id] ?? {
  name: id, term: "", unit: metricOf(id)?.share === false ? "count" : "score", what: always("This page has no words for it yet."), doesNotSay: always("This page has no words for it yet."),
};

/** The sections of the course that tell a metric, with their titles. */
const TOLD: readonly { in: InTheCourse; metrics: readonly string[] }[] = [
  { in: { slug: "retrieval-metrics", section: { id: "found", title: "Found or not: hit rate, recall, precision" } }, metrics: ["hit", "recall", "within_a_prompt", "precision", "f1", "prompt_precision", "prompt_iou"] },
  { in: { slug: "retrieval-metrics", section: { id: "places", title: "At which place: MRR, MAP, NDCG" } }, metrics: ["mrr", "map", "ndcg"] },
  { in: { slug: "rag-evaluation", section: { id: "faithful", title: "Kept to the passages: faithfulness" } }, metrics: ["faithfulness", "noise"] },
  { in: { slug: "rag-evaluation", section: { id: "asked", title: "Answers what was asked: answer relevancy" } }, metrics: ["answer_relevancy"] },
  { in: { slug: "rag-evaluation", section: { id: "passages", title: "The passages, judged: context precision and recall" } }, metrics: ["context_recall", "context_precision", "names_covered"] },
  { in: { slug: "rag-evaluation", section: { id: "correct", title: "Correct: answer correctness and similarity" } }, metrics: ["answer_correctness", "similarity", "exact_match", "word_f1"] },
  { in: { slug: "rag-evaluation", section: { id: "citations", title: "Citations and refusals" } }, metrics: ["citations_present", "citation_recall", "citation_precision", "declined_rightly", "declined_wrongly"] },
  { in: { slug: "production-rag", section: { id: "time", title: "Time: latency, p50 and p95" } }, metrics: ["time_to_find", "time_to_answer"] },
  { in: { slug: "production-rag", section: { id: "cost", title: "Cost: tokens and prices" } }, metrics: ["tokens", "cost"] },
];

/** Where the course tells a metric. Of one that a newer server has, it tells nothing. */
export const toldIn = (id: string): InTheCourse | undefined => TOLD.find(({ metrics }) => metrics.includes(id))?.in;

/** All of them, in the order of the room. */
export const IN_ORDER: readonly string[] = GROUPS.flatMap(({ metrics }) => metrics);

/** Ticked for someone who has not chosen: they need no answer, so none of them asks the chat model anything. */
export const AT_FIRST: readonly string[] = ["hit", "recall", "within_a_prompt", "mrr", "time_to_find"];

/** What is measured with another one, whether it is ticked or not: recall alone would let large passages win by their size. */
export const COMES_WITH: Readonly<Record<string, string>> = { within_a_prompt: "recall" };

/** What is sent for what is ticked. */
export function withCompany(ticked: ReadonlySet<string>): string[] {
  return IN_ORDER.filter((id) => ticked.has(id) || ticked.has(COMES_WITH[id] ?? ""));
}
