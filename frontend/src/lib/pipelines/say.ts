/** A pipeline in plain words: in one line, stage by stage, and what one changes against another. */

import type { Pipeline } from "@/lib/api/pipelines";
import { formatNumber, plural } from "@/lib/utils/format";
import { chosenIn, isTaken, optionOf, same, stageOf, type Server } from "./pipeline";
import { OPTION_WORDS, SETTING_WORDS } from "./words";

const SMALL = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** "three passages", "20 passages": a small number reads better as a word. */
const few = (n: number, one: string, many?: string): string => (n < SMALL.length && Number.isInteger(n) ? `${SMALL[n]} ${n === 1 ? one : many ?? `${one}s`}` : plural(n, one, many));

const characters = (n: number) => plural(n, "character");
const percent = (share: number) => `${Math.round(share * 100)}%`;
const choice = (setting: string, value: string) => SETTING_WORDS[setting].choices![value].toLowerCase();

const lowered = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
export const raised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The model by the name people know, or by its own. */
function modelOf({ vectors: { model } }: Pipeline): string {
  const known = ["vectors.minilm", "vectors.bge_small"].find((id) => optionOf(id).when!.value === model);
  return known ? OPTION_WORDS[known].name : model;
}

const CUTS: Record<Pipeline["cutting"]["by"], (size: string) => string> = {
  length: (size) => `cut every ${size}`,
  sentences: (size) => `whole sentences of ${size}`,
  breaks: (size) => `cut at the largest break, up to ${size}`,
  headings: (size) => `cut at headings, up to ${size}`,
  meaning: (size) => `cut where the subject changes, up to ${size}`,
};
const SEARCHES: Record<Pipeline["searching"]["by"], string> = { both: "both searches", words: "word search alone", meaning: "meaning search alone" };
const READERS: Record<Pipeline["second_reading"]["by"], (n: string) => string> = {
  off: () => "no second reading",
  reader: (n) => `the best ${n} read again`,
  small_reader: (n) => `the best ${n} read again by the smaller reader`,
  chat_model: (n) => `the best ${n} sorted by the chat model`,
};
const MODES: Record<Pipeline["steps"]["mode"], (steps: Pipeline["steps"]) => string> = {
  straight: () => "one search",
  files_first: ({ files }) => `the ${few(files, "best file", "best files")} first`,
  names: ({ hops }) => `rare names followed ${few(hops, "step")} from passage to passage`,
  look_again: ({ good_enough }) => `a second search if the best passage scores below ${good_enough}`,
  step_by_step: ({ rounds }) => `one search, and up to ${few(rounds, "more", "more")}, step by step`,
  model_decides: ({ rounds }) => `searches as the chat model decides, in up to ${few(rounds, "turn")}`,
};
const ORDERS: Record<Pipeline["sent"]["order"], string> = { best_first: "the best passage first", both_ends: "the best passages first and last", as_in_the_file: "passages in the order of the file" };
const small = (n: number) => (n < SMALL.length ? SMALL[n] : formatNumber(n));

/**
 * Everything that can be said of a pipeline, one phrase for each part of it, in the order of the work. What does nothing where it
 * stands (the merging constant of a search by words alone) has no phrase. The `main` ones make the line that stands for all.
 */
const PHRASES: ReadonlyArray<{ stage: string; main?: (p: Pipeline) => boolean; /** The setting it is about, where only some chat models take that. */ of?: string; say: (p: Pipeline) => string | null }> = [
  { stage: "cleaning", say: ({ cleaning }) => (cleaning.tidy ? "the text tidied" : "the text as it was read") },
  { stage: "cleaning", say: ({ cleaning: { repeated_lines: n } }) => (n === null ? "repeated lines kept" : `lines on more than ${n}% of the pages left out`) },
  { stage: "cleaning", say: ({ cleaning }) => (cleaning.column_names ? "column names repeated in each row" : "column names said once") },
  { stage: "cleaning", say: ({ cleaning: { hide } }) => (hide.length ? `${hide.map((one) => choice("cleaning.hide", one)).join(", ")} hidden` : "nothing hidden") },
  { stage: "cutting", main: () => true, say: ({ cutting: { by, size } }) => CUTS[by](characters(size)) },
  { stage: "cutting", say: ({ cutting: { by, overlap } }) => (by === "meaning" ? null : overlap ? `${characters(overlap)} repeated in the next passage` : "nothing repeated in the next passage") },
  { stage: "cutting", say: ({ cutting: { by, deepest_heading: level } }) => (by === "headings" ? `a new passage at headings down to level ${level}` : null) },
  { stage: "cutting", say: ({ cutting: { by, jump } }) => (by === "meaning" ? `a cut at the largest ${100 - jump} in 100 jumps` : null) },
  {
    stage: "cutting", main: ({ cutting }) => !!cutting.large,
    say: ({ cutting: { large } }) => (large ? `the larger piece of ${characters(large.size)} sent${large.swap === "most" ? " when most of it was found" : ""}` : "the passages themselves sent"),
  },
  { stage: "vectors", main: ({ vectors }) => vectors.model !== optionOf("vectors.minilm").when!.value, say: (p) => `vectors by ${modelOf(p)}` },
  {
    stage: "vectors",
    say: ({ vectors: { in_front } }) => (in_front.length ? `${in_front.map((one) => lowered(SETTING_WORDS["vectors.in_front"].choices![one])).join(" and ")} read before each passage` : "nothing read before a passage"),
  },
  { stage: "copies", say: ({ copies }) => (copies.exact ? "exact copies searched once" : "exact copies searched each time") },
  { stage: "copies", say: ({ copies: { near } }) => (near === null ? "near copies searched each" : `passages that are ${near}% alike searched once`) },
  { stage: "question", say: ({ question: { follow_up_turns: n } }) => (n ? `a follow-up restated from the last ${few(n, "question")}` : "a follow-up searched for as it stands") },
  { stage: "question", say: ({ question }) => (question.clean_up ? "the question cleaned up" : "the question as it was typed") },
  { stage: "question", say: ({ question: { abbreviations } }) => { const n = Object.keys(abbreviations).length; return n ? `${few(n, "abbreviation")} written out` : "no abbreviations written out"; } },
  { stage: "question", say: ({ question: { wordings: n } }) => (n ? `${few(n, "other wording")}` : "no other wordings") },
  { stage: "question", say: ({ question: { imagined: n } }) => (n ? few(n, "imagined answer") : "no imagined answer") },
  { stage: "question", say: ({ question }) => (question.wider ? "the wider question too" : "no wider question") },
  { stage: "question", say: ({ question: { parts: n } }) => (n ? `split into up to ${few(n, "part")}` : "not split") },
  { stage: "question", say: ({ question: { route } }) => ({ off: "every question searched for", rules: "rules say whether to search", model: "the chat model says whether to search" })[route] },
  { stage: "searching", main: () => true, say: ({ searching: { by } }) => SEARCHES[by] },
  { stage: "searching", say: ({ searching: { by, merge } }) => (by === "both" ? `merged by ${merge}` : null) },
  { stage: "searching", say: ({ searching: { shortlist } }) => `${few(shortlist, "passage")} from each search` },
  { stage: "searching", say: ({ searching: { by, merge, constant } }) => (by === "both" && merge === "place" ? `a merging constant of ${formatNumber(constant)}` : null) },
  { stage: "searching", say: ({ searching: { by, meaning_weight } }) => (by === "both" ? `the search by meaning counts for ${percent(meaning_weight)}` : null) },
  { stage: "searching", say: ({ searching: { by, merge, scale } }) => (by === "both" && merge === "score" ? `scores on one scale, ${choice("searching.scale", scale)}` : null) },
  { stage: "searching", say: ({ searching: { by, k1, b } }) => (by === "meaning" ? null : `k1 ${k1} and b ${b} in the word search`) },
  { stage: "searching", say: ({ searching: { only } }) => (only.documents.length ? `only in ${few(only.documents.length, "file")}` : "in all files") },
  { stage: "searching", say: ({ searching: { only } }) => (only.kinds.length ? `only ${only.kinds.map((kind) => SETTING_WORDS["searching.only.kinds"].choices![kind] ?? kind).join(", ")}` : "every kind of file") },
  { stage: "searching", say: ({ searching: { only } }) => (only.labels.length ? `only the ${only.labels.length === 1 ? "label" : "labels"} ${only.labels.join(", ")}` : "every label") },
  { stage: "searching", say: ({ searching: { only } }) => (only.added_after === null ? "files of any day" : `only files added after ${new Date(only.added_after * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}`) },
  { stage: "searching", say: ({ searching: { only } }) => (only.names_year === null ? "whatever year a passage names" : `only passages that name ${only.names_year}`) },
  { stage: "second_reading", main: ({ second_reading }) => second_reading.by !== "off", say: ({ second_reading: { by, reads } }) => READERS[by](small(reads)) },
  {
    stage: "sent", main: () => true,
    say: ({ sent: { count, characters: most } }) => (most === null ? `${few(count, "passage")} sent` : `up to ${characters(most)} sent`),
  },
  { stage: "sent", say: ({ sent: { nothing_below: least } }) => (least ? `nothing below a similarity of ${least}` : "however unlike the question") },
  { stage: "sent", say: ({ sent: { variety, variety_among } }) => (variety === null ? "repeats sent too" : `varied, ${percent(variety)} by fit, among the best ${formatNumber(variety_among)}`) },
  { stage: "sent", say: ({ sent: { neighbours: n } }) => (n ? `${few(n, "neighbor")} on each side sent too` : "no neighbors sent") },
  { stage: "sent", say: ({ sent: { order } }) => ORDERS[order] },
  { stage: "answer", say: ({ answer }) => (answer.strict ? "from the passages alone" : "the chat model may add what it knows") },
  { stage: "answer", say: ({ answer }) => (answer.say_where_from ? "the chat model is told where each passage is from" : "the chat model is not told where a passage is from") },
  { stage: "answer", say: ({ answer }) => (answer.add.trim() ? "your own instructions" : "no instructions of your own") },
  { stage: "answer", of: "answer.temperature", say: ({ answer }) => `room for chance ${answer.temperature}` },
  { stage: "answer", of: "answer.max_tokens", say: ({ answer }) => `answers of up to ${plural(answer.max_tokens, "word piece")}` },
  { stage: "steps", main: ({ steps }) => steps.mode !== "straight", say: ({ steps }) => MODES[steps.mode](steps) },
];

/** What `next` does otherwise than `before`, a phrase for each. Two that differ only in what does nothing have none. */
export function changesInWords(before: Pipeline, next: Pipeline): string[] {
  return PHRASES.flatMap(({ say }) => { const said = say(next); return said !== null && said !== say(before) ? [raised(said)] : []; });
}

/** "Whole sentences of 500 characters, both searches, three passages sent", and how many other choices differ from `site`. One that does nothing on this `server` is not counted. */
export function inWords(pipeline: Pipeline, site?: Pipeline, server?: Pick<Server, "offered">): string {
  const main = PHRASES.filter((phrase) => phrase.main?.(pipeline));
  const others = site ? PHRASES.filter((phrase) => !main.includes(phrase) && !(server && phrase.of && !isTaken(phrase.of, server)) && !same(phrase.say(pipeline), phrase.say(site)) && phrase.say(pipeline) !== null).length : 0;
  const line = main.map(({ say }) => say(pipeline)).join(", ");
  return raised(others ? `${line}, and ${few(others, "other change")}` : line);
}

const names = (ids: readonly string[]) => raised(ids.map((id) => lowered(OPTION_WORDS[id].name)).join(", "));

/** What a pipeline does at a stage, as short as the list of stages needs it. */
export function atStage(pipeline: Pipeline, id: string): string {
  const { cutting, vectors, searching, second_reading, sent, answer, question, steps } = pipeline;
  const chosen = chosenIn(pipeline, stageOf(id)).map((option) => option.id);
  switch (id) {
    case "cleaning": return chosen.length ? `${chosen.length} of ${stageOf(id).options.length} turned on` : "As it was read";
    case "facts": return pipeline.searching.only.names_year === null ? "From the file" : "From the file and the text";
    case "changed_file": return "Not part of a pipeline";
    case "cutting": return `${OPTION_WORDS[`cutting.${cutting.by}`].name}, ${formatNumber(cutting.size)}${cutting.large ? `, sent as ${formatNumber(cutting.large.size)}` : ""}`;
    case "vectors": return `${modelOf(pipeline)}${["", `, ${vectors.in_front[0]} in front`, ", both in front"][vectors.in_front.length]}`;
    case "copies": return chosen.length ? names(chosen) : "Searched each time";
    case "question": {
      const more = chosen.filter((one) => one !== "question.follow_up").length;
      return `${question.follow_up_turns ? "Follow-ups restated" : "As it stands"}${more ? `, ${more} more` : ""}`;
    }
    case "searching": return `${raised(SEARCHES[searching.by])}${Object.values(searching.only).some((one) => (Array.isArray(one) ? one.length : one !== null)) ? ", in some files" : ""}`;
    case "second_reading": return second_reading.by === "off" ? "Off" : `${OPTION_WORDS[`second_reading.${second_reading.by}`].name}`;
    case "sent": return raised(sent.characters === null ? few(sent.count, "passage") : `up to ${characters(sent.characters)}`);
    case "answer": return `${answer.strict ? "Strict" : "Helpful"}${answer.add.trim() ? ", with your instructions" : ""}`;
    case "steps": return OPTION_WORDS[`steps.${steps.mode}`].name;
    default: return names(chosen);
  }
}
