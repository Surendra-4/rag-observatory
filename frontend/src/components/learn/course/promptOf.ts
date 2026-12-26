import { exampleQuestion } from "@/lib/learn/course";

/** How much of a passage is shown. */
const SHOWN = 96;
const shortened = (text: string): string => (text.length > SHOWN ? `${text.slice(0, text.lastIndexOf(" ", SHOWN))} …` : text);

export type PromptPart = { name: string; says: string; lines: readonly string[] };

/** The prompt that the product would send for a question of the example, in its three parts. The rules and the question are whole, and each passage is only begun. */
export function promptOf(id = "food"): PromptPart[] {
  const { question, steps } = exampleQuestion(id);
  const [rules, asked] = steps.prompt.messages ?? [];
  // From one numbered passage to the next. The lines with the mark, before and after them, are of the prompt and not of a file.
  const [begin, ...inside] = (asked?.content ?? "").split(/\n(?==== \w+ passages end ===)/)[0].split(/\n+(?=\[\d+\] )/);
  if (rules?.role !== "system" || !/^=== \w+ passages begin ===$/.test(begin) || !inside.length || !asked.content.endsWith(`Question: ${question}`)) throw new Error(`The prompt of “${id}” is not made as it was.`);
  return [
    { name: "The rules", says: "The same for every question.", lines: rules.content.split("\n\n") },
    { name: "The passages", says: "Those that were kept, each with its number.", lines: inside.map((passage) => shortened(passage.replace(/\s+/g, " ").trim())) },
    { name: "The question", says: "As it was asked.", lines: [question] },
  ];
}
