/**
 * What reads differently for someone at the example on the public home page. They have no files, no server and no
 * settings of their own yet, so nothing here sends them to any of those. All that is not here they read as in `steps.ts`.
 */

import type { AnswerSteps } from "@/lib/api/steps";
import { plural } from "@/lib/utils/format";
import { SMALL_LIBRARY_NOTE } from "./indexes";
import { MEASURED } from "./measured";
import { NOT_RUN, type StepId } from "./steps";

/** What a step does. The others do the same everywhere. */
export const EXAMPLE_WHAT: Partial<Record<StepId, string>> = {
  question: "Takes in the question and settles which files are searched.",
  answer: "A chat model writes the answer, and is asked to give a passage number after each statement.",
};

/** What to look at in the answer. */
export const EXAMPLE_ANSWER_LOOK = "Here no model wrote it: the answer was written in advance, from the passages in the prompt. Check whether its numbers lead to what it says.";

/**
 * What three of the steps say while they are closed. In Ask those lines speak to the person who asked; here nobody did.
 * The lines of the other steps say only what was found, so the example has them as Ask has.
 */
export function exampleLines({ sent_on, prompt }: Pick<AnswerSteps, "sent_on" | "prompt">): Record<"question" | "prompt" | "answer", string> {
  const characters = prompt.messages.reduce((sum, { content }) => sum + content.length, 0);
  return {
    question: "Searched for as it was asked",
    prompt: `${plural(sent_on.passages.length, "passage")} and the question, ${plural(characters, "character")} in all`,
    answer: "Written in advance, for this example",
  };
}

/** Only what is switched off reads differently: the example leaves out nothing for lack of a model. */
export const EXAMPLE_NOT_RUN: Readonly<Record<keyof typeof NOT_RUN, string>> = {
  ...NOT_RUN,
  switched_off: "It is switched off in this example, as it is on a new server.",
};

export const EXAMPLE_LIBRARY_NOTE = {
  title: SMALL_LIBRARY_NOTE.title,
  text: `An exact scan of a few hundred passages, as in this example, is already instant: ${MEASURED.scanOfFew} No index here will feel faster. Build them to see what each one saves, and what it misses in return.`,
} as const;
