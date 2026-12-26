/** What there is to choose at a stage: groups of which one is chosen, and switches that stand for themselves. */

import type { Option, Stage } from "@/content/pipelines";
import type { Pipeline } from "@/lib/api/pipelines";
import { chooses, optionOf, turned, valueAt, withValue } from "@/lib/pipelines/pipeline";
import { ASKS, OPTION_WORDS, OTHERWISE, type OptionWords } from "@/lib/pipelines/words";

export interface Choice {
  key: string;
  words: OptionWords;
  /** Missing for "nothing is done here", which every server can do. */
  option?: Option;
  chosen: (pipeline: Pipeline) => boolean;
  choose: (pipeline: Pipeline) => Pipeline;
}

export type Group =
  /** One of them is always chosen. */
  | { kind: "one"; id: string; asks: string; choices: Choice[] }
  /** Each is on or off by itself. */
  | { kind: "each"; id: string; options: Option[] }
  /** Nothing to press: it is always so, or it takes effect once its setting is filled in. */
  | { kind: "told"; id: string; option: Option };

/** They work as soon as something is written into their setting, or always, with one of its values. */
const BY_THEIR_SETTING = ["question.abbreviations", "answer.instructions", "sent.order"];
/** An amount of text takes the place of a number of passages, though the pipeline holds both. */
const AMOUNT = ["sent.count", "sent.characters"];

const wordsOf = (option: Option): OptionWords => OPTION_WORDS[option.id];

function amount(): Group {
  const [count, characters] = AMOUNT.map(optionOf);
  const byText = (pipeline: Pipeline) => pipeline.sent.characters !== null;
  return {
    kind: "one", id: "sent.count", asks: ASKS["sent.count"],
    choices: [
      { key: count.id, words: wordsOf(count), option: count, chosen: (p) => !byText(p), choose: (p) => turned(p, characters, false) },
      { key: characters.id, words: wordsOf(characters), option: characters, chosen: byText, choose: (p) => turned(p, characters, true) },
    ],
  };
}

/** The choices of one setting, in the order in which the server lists them. */
function oneOf(setting: string, options: readonly Option[]): Group {
  const choices = options.map((option): Choice => ({
    key: option.id, words: wordsOf(option), option, chosen: (p) => chooses(p, option),
    // Another model has no name yet: the person writes it.
    choose: (p) => (option.when!.how === "other" ? withValue(p, setting, "") : withValue(p, setting, option.when!.value)),
  }));
  const none = OTHERWISE[setting];
  const first = none && { key: `${setting}:otherwise`, words: none, chosen: (p: Pipeline) => valueAt(p, setting) === none.value, choose: (p: Pipeline) => withValue(p, setting, none.value) };
  return { kind: "one", id: setting, asks: ASKS[setting], choices: first ? [first, ...choices] : choices };
}

/** Which of the groups are there with this pipeline: with one search alone there is nothing to merge. */
const isThere = (group: Group, { searching }: Pipeline): boolean => group.id !== "searching.merge" || searching.by === "both";

export function groupsOf(stage: Stage, pipeline: Pipeline): Group[] {
  const groups: Group[] = [];
  const done = new Set<string>();
  for (const option of stage.options) {
    if (done.has(option.id)) continue;
    const setting = option.when?.setting;
    const together = option.when && ["equals", "other"].includes(option.when.how) ? stage.options.filter(({ when }) => when?.setting === setting) : [option];
    if (option.id === AMOUNT[0]) {
      groups.push(amount());
      AMOUNT.forEach((id) => done.add(id));
    } else if (together.length > 1 || (setting && Object.hasOwn(OTHERWISE, setting))) {
      groups.push(oneOf(setting!, together));
    } else if (!option.when || BY_THEIR_SETTING.includes(option.id) || option.id === "facts.in_the_text") {
      groups.push({ kind: "told", id: option.id, option });
    } else {
      const last = groups.at(-1);
      if (last?.kind === "each") last.options.push(option);
      else groups.push({ kind: "each", id: option.id, options: [option] });
    }
    together.forEach(({ id }) => done.add(id));
  }
  return groups.filter((group) => isThere(group, pipeline));
}
