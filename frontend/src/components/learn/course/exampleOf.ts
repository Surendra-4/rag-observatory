import library from "@/content/example/library.json";
import { firstSentence } from "@/lib/findings/text";
import { exampleQuestion, type Block } from "@/lib/learn/course";

/** What an example shows, from the files that the home page has it from: the question, the words of the passage, the answer's first sentence. */
export function exampleOf({ question: id, citation }: Extract<Block, { type: "example" }>) {
  const { question, answer, citations } = exampleQuestion(id);
  const cited = citations.find(({ rank }) => rank === citation);
  const passage = library.passages.find(({ chunk_id }) => chunk_id === cited?.chunk_id);
  const file = library.documents.find(({ doc_id }) => doc_id === passage?.doc_id);
  if (!cited || !file) throw new Error(`The answer to “${id}” has no passage ${citation}.`);
  return { question, quote: cited.quote, file: file.title, answer: firstSentence(answer), n: citation };
}
