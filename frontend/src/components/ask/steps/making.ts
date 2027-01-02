/** How an answer is being made, or was: how far the work is, and what each step says in one line. */

import { fileTitle } from "@/components/files/kinds";
import type { StepStatus } from "@/components/ui/Thread";
import type { AnswerStep, QuestionStep, RankedList, SearchSteps, StepPassage, StepsSoFar } from "@/lib/api/steps";
import { formatNumber, formatPlace, formatTime, modelName, plural } from "@/lib/utils/format";
import { mergedOf, onlySearch, reasonIn } from "./throughAPipeline";

/** The steps of the thread, in the order the server takes them. The first six are the search. */
export const THREAD = ["question", "meaning_search", "word_search", "merge", "second_reading", "sent_on", "prompt", "answer"] as const;
export const SEARCH_ONLY = 6;
export type ThreadStepId = (typeof THREAD)[number];

/** What the page knows about the work, beside the steps themselves. */
export type Standing =
  | "running"
  | "over"
  /** The person pressed Stop. */
  | "stopped"
  /** The connection broke on the way. */
  | "broken"
  /** The server said why there is no answer: a limit, or a model that did not reply. */
  | "refused";

export interface Making {
  /** As it was typed. */
  question: string;
  /** Null until the search is done: its six steps come together. */
  steps: StepsSoFar | null;
  standing: Standing;
}

/** A step that is done has no status: it looks as it will when the answer is read later. */
export interface Line {
  status?: StepStatus;
  said?: string;
  /** Where it names a file, the same in parts, for `FileName` to keep that name in one piece. */
  parts?: readonly [before: string, file: string | null, after: string];
}

const naming = (before: string, file: string | null, after = ""): Line => ({ said: `${before}${fileTitle(file)}${after}`, parts: [before, file, after] });

const shortModel = (model: string | null): string => (model && modelName(model)) || "the chat model";

/** What a passage is called in every list: "Handbook", "page 3, passage 12". */
export function nameOf(passage: StepPassage): { title: string; detail?: string } {
  const where = [passage.page_number != null && `page ${passage.page_number}`, passage.chunk_index != null && `passage ${passage.chunk_index + 1}`];
  return { title: fileTitle(passage.document_name), detail: where.filter(Boolean).join(", ") || undefined };
}

/** " · 9.8 ms" at the end of a line, for whoever is told the times. */
const took = (ms: number | null | undefined): string => (ms == null ? "" : ` · ${formatTime(ms)}`);

function questionLine({ asked, searched, reworded }: QuestionStep): string {
  const how = searched === asked ? "Searched for as you asked it" : `Restated as “${searched}”`;
  if (!reworded.ran) return how;
  const imagined = reworded.imagined_answers.length ? ` and ${plural(reworded.imagined_answers.length, "imagined answer")}` : "";
  return `${how}, in ${plural(reworded.phrasings.length, "wording")}${imagined}`;
}

function foundLine(lists: readonly RankedList[], passages: SearchSteps["passages"], nothing: string): Line {
  const best = lists.find((list) => list.passages.length)?.passages[0];
  if (!best) return { said: nothing };
  const all = plural(new Set(lists.flatMap((list) => list.passages.map((passage) => passage.chunk_id))).size, "passage");
  const from = passages[best.chunk_id].document_name;
  return lists.length > 1 ? naming(`${all} in ${lists.length} lists, best from `, from) : naming(`${all}, best from `, from, took(lists[0].latency_ms));
}

function mergeLine(steps: SearchSteps): string {
  const { merge, meaning_search, word_search } = steps;
  const all = plural(merge.passages.length, "passage");
  const lists = mergedOf(steps, meaning_search.lists).length + mergedOf(steps, word_search.lists).length;
  const both = merge.passages.filter(({ ranks }) => Object.keys(ranks).length > 1).length;
  const said = lists > 2 ? `${all} out of ${lists} lists` : `${all}, ${both === merge.passages.length ? "all" : both || "none"} in both lists`;
  return `${said}${took(merge.latency_ms)}`;
}

function secondReadingLine({ second_reading: { passages, latency_ms }, merge, passages: known }: SearchSteps): Line {
  const [first] = passages;
  const [again, time] = [`${plural(passages.length, "passage")} read again: `, took(latency_ms)];
  if (first.chunk_id === merge.passages[0].chunk_id) return { said: `${again}the first stayed first${time}` };
  const { detail } = nameOf(known[first.chunk_id]);
  return naming(again, known[first.chunk_id].document_name, `${detail ? `, ${detail}` : ""} is now first${time}`);
}

function sentOnLine({ sent_on, merge, chosen }: SearchSteps): string {
  const [kept, all] = [sent_on.passages.length, merge.passages.length];
  if (chosen?.ran) return `${plural(kept, "passage")}, chosen from ${formatNumber(all)}`;
  if (kept === all) return all === 1 ? "The only passage" : `All ${plural(all, "passage")}`;
  return `The best ${kept === 1 ? "" : `${kept} `}of ${plural(all, "passage")}`;
}

/** Why there is no answer, when the server gives no reason in words. */
const ENDED_BADLY = { declined: "A safety check stopped the model.", empty: "The model wrote nothing.", failed: "The model could not be reached, or broke off." } as const;

export function endingOf({ ended, message }: AnswerStep): string {
  if (ended === "declined" || ended === "empty" || ended === "failed") return message || ENDED_BADLY[ended];
  return ended === "cut_short" ? "Stopped early, because the model ran out of room" : "Finished";
}

/** Said of a step that the answer did not get to. */
const LEFT: Record<Exclude<Standing, "running">, string | undefined> = {
  over: undefined,
  stopped: "You stopped the answer before this.",
  broken: "The connection broke before this.",
  refused: "It did not get this far.",
};

function promptLine({ steps, standing }: { steps: StepsSoFar; standing: Standing }): Line {
  const { prompt, sent_on } = steps;
  if (!prompt) return standing === "running" ? { status: "running" } : { status: "waiting", said: LEFT[standing] };
  const characters = prompt.messages.reduce((sum, message) => sum + (message.chars ?? message.content.length), 0);
  return { said: `${plural(sent_on.passages.length, "passage")} and your question, ${plural(characters, "character")} in all` };
}

function answerLine({ steps: { prompt, answer }, standing }: { steps: StepsSoFar; standing: Standing }): Line {
  if (answer) {
    const written = answer.tokens?.answer;
    const said = endingOf(answer);
    const bad = answer.ended !== "complete" && answer.ended !== "cut_short";
    return bad ? { status: "failed", said } : { said: written ? `${said}. ${plural(written, "token")} written` : said };
  }
  if (standing === "running") return prompt ? { status: "running", said: `${shortModel(prompt.model)} is writing` } : { status: "waiting" };
  if (!prompt) return { status: "waiting", said: LEFT[standing] };
  if (standing === "stopped") return { said: "You stopped it before it was finished" };
  return { status: "failed", said: standing === "refused" ? "No answer came back." : "The connection broke before it was finished." };
}

function lineOf(id: Exclude<ThreadStepId, "question">, steps: StepsSoFar, standing: Standing): Line {
  switch (id) {
    case "meaning_search": return foundLine(steps.meaning_search.lists, steps.passages, "Found nothing");
    case "word_search": return foundLine(steps.word_search.lists, steps.passages, "No passage has any of these words");
    case "merge": return { said: mergeLine(steps) };
    case "second_reading": return secondReadingLine(steps);
    case "sent_on": return { said: sentOnLine(steps) };
    case "prompt": return promptLine({ steps, standing });
    case "answer": return answerLine({ steps, standing });
  }
}

/** Why a step did not run, in words; null for one that did, or that is still to come. */
function whyNot(id: Exclude<ThreadStepId, "question">, steps: StepsSoFar): string | null {
  const step = steps[id];
  const only = onlySearch(steps);
  if (only && id === "merge" && step?.ran) return "Only one search ran, so there was nothing to merge.";
  if (!step || step.ran) return null;
  if (only && (id === "meaning_search" || id === "word_search")) return `This pipeline searches by ${only === "meaning_search" ? "meaning" : "words"} alone.`;
  // When the chat model could not be asked, or its reply was no use, the message says more than the reason does.
  return (id === "answer" && steps.answer?.message) || (id === "second_reading" && steps.second_reading.problem) || reasonIn(steps, step.reason);
}


/** One line for each step, in the order of `THREAD`. */
export function linesOf({ question, steps, standing }: Making): Record<ThreadStepId, Line> {
  const lines = Object.fromEntries(THREAD.map((id): [ThreadStepId, Line] => [id, { status: "waiting" }])) as Record<ThreadStepId, Line>;
  if (!steps) return { ...lines, question: { status: "running", said: `“${question}”` } };
  const { reason } = steps.question.restated;
  let before = reason === "nothing_to_read" ? reasonIn(steps, reason) : null;
  lines.question = before === null ? { said: questionLine(steps.question) } : { status: "skipped", said: before };
  for (const id of THREAD) {
    if (id === "question") continue;
    const not = whyNot(id, steps);
    lines[id] = not === null ? lineOf(id, steps, standing) : { status: "skipped", said: not === before ? "For the same reason." : not };
    before = not;
  }
  return lines;
}

/** The whole of it in a sentence, for when the thread is closed. `failed`: the chat model was asked, and there is no answer. */
export function summaryOf({ steps }: Making, failed = false): string {
  if (!steps) return "Searching your files";
  const { merge, sent_on, prompt, chosen } = steps;
  if (!merge.ran) return reasonIn(steps, merge.reason);
  const [all, kept] = [merge.passages.length, sent_on.passages.length];
  const those = chosen?.ran ? formatNumber(kept) : kept < all ? (kept === 1 ? "the best one" : `the best ${kept}`) : all === 1 ? "it" : "all of them";
  const found = `Found ${plural(all, "passage")}`;
  if (prompt?.ran) return `${found} and gave ${those} to ${shortModel(prompt.model)}${failed ? ", but no answer came back" : ""}.`;
  return `${found} and kept ${those}. ${reasonIn(steps, prompt?.reason ?? null)}`.trim();
}

const best = (lists: readonly RankedList[], id: string): number | null => {
  const places = lists.flatMap((list) => list.passages.filter((passage) => passage.chunk_id === id).map((passage) => passage.rank));
  return places.length ? Math.min(...places) : null;
};

/** Where one passage stood at every step: "2nd in meaning search, no place in word search, 3rd after the merge, then left out." */
export function journeyOf(id: string, steps: SearchSteps): string {
  const { meaning_search, word_search, merge, second_reading, sent_on } = steps;
  const placed = (place: number | null | undefined, where: string) => `${place ? formatPlace(place) : "no place"} ${where}`;
  const only = onlySearch(steps);
  const parts = only ? [placed(best(steps[only].lists, id), only === "meaning_search" ? "in meaning search" : "in word search")] : [
    placed(best(meaning_search.lists, id), "in meaning search"),
    placed(best(word_search.lists, id), "in word search"),
    placed(merge.passages.find((passage) => passage.chunk_id === id)?.rank, "after the merge"),
  ];
  const again = second_reading.passages.find((passage) => passage.chunk_id === id);
  if (again) parts.push(placed(again.rank, "after the second reading"));
  const kept = sent_on.passages.find((passage) => passage.chunk_id === id);
  const said = `${parts.join(", ")}, then ${kept ? `kept as passage ${kept.rank}` : "left out"}.`;
  return said[0].toUpperCase() + said.slice(1);
}

// ---- The answer in five steps ---------------------------------------------- //

/** How many passages the lists of a search hold between them. */
const foundBy = (lists: readonly RankedList[]): number => new Set(lists.flatMap((list) => list.passages.map((passage) => passage.chunk_id))).size;

/**
 * What the search did, in counts, for the line above the steps: "Searched 281 passages: 10 by meaning + 10 by words,
 * merged 20, read 10 again, sent 3 to the model, 2 cited in the answer". `among`: how many there were to search, where
 * that is known. `cited`: how many the answer names.
 */
export function countsOf(steps: SearchSteps, { among, cited, searchOnly }: { among: number | null; cited: number; searchOnly?: boolean }): string {
  const { meaning_search, word_search, merge, second_reading, sent_on } = steps;
  const searches = [
    meaning_search.ran && `${formatNumber(foundBy(meaning_search.lists))} by meaning`,
    word_search.ran && `${formatNumber(foundBy(word_search.lists))} by words`,
  ].filter(Boolean).join(" + ");
  const kept = formatNumber(sent_on.passages.length);
  return `${among ? `Searched ${plural(among, "passage")}: ` : "Found "}${[
    searches,
    !onlySearch(steps) && `merged ${formatNumber(merge.passages.length)}`,
    second_reading.ran && `read ${formatNumber(second_reading.passages.length)} again`,
    // One way of counting, in the words of what happened: what the model was given, and of that what the answer points at.
    searchOnly ? `kept ${kept}` : `sent ${kept} to the model`,
    !searchOnly && cited > 0 && `${formatNumber(cited)} cited in the answer`,
  ].filter(Boolean).join(", ")}`;
}

/** One line of the plain list: a step by its own name, and what is told inside it. */
export interface Row {
  id: ThreadStepId;
  parts: readonly ThreadStepId[];
}

/** The question stands above the numbered steps. What was kept and what the chat model was given belong to the answer. */
const FIVE: readonly Row[] = [
  { id: "meaning_search", parts: ["meaning_search"] },
  { id: "word_search", parts: ["word_search"] },
  { id: "merge", parts: ["merge"] },
  { id: "second_reading", parts: ["second_reading"] },
  { id: "answer", parts: ["sent_on", "prompt", "answer"] },
];
/** A search for passages has no answer: it ends with what was kept. */
export const rowsOf = (searchOnly = false): readonly Row[] => (searchOnly ? [...FIVE.slice(0, -1), { id: "sent_on", parts: ["sent_on"] }] : FIVE);

/** How a row stands, from its parts: what went wrong before what is under way, and that before what is to come. */
export function standingOf({ parts }: Row, lines: Record<ThreadStepId, Line>): Line {
  for (const status of ["failed", "running"] as const) {
    const part = parts.find((id) => lines[id].status === status);
    if (part) return lines[part];
  }
  // The first that did not come to anything says why. Those after it only repeat that.
  const left = parts.find((id) => lines[id].status !== undefined);
  return left ? lines[left] : {};
}

/** What came of a step that ran, for the end of its row: "10 passages". */
export function countOf(id: ThreadStepId, { meaning_search, word_search, merge, second_reading, sent_on }: SearchSteps): string {
  switch (id) {
    case "meaning_search": return plural(foundBy(meaning_search.lists), "passage");
    case "word_search": return plural(foundBy(word_search.lists), "passage");
    case "merge": return plural(merge.passages.length, "passage");
    case "second_reading": return plural(second_reading.passages.length, "passage");
    case "sent_on": return `${plural(sent_on.passages.length, "passage")} kept`;
    case "answer": return `${plural(sent_on.passages.length, "passage")} sent to the model`;
    default: return "";
  }
}
