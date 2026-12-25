/*
 * The worked example on the home page: four texts, and five questions asked of them.
 * `scripts/build_example.py` makes these files with the real pipeline. To change the example,
 * change the texts or the questions there and run it again.
 *
 *   src/content/example/library.json     ExampleLibrary
 *   src/content/example/questions.json   ExampleQuestion[]
 *   public/example/vectors.f32           one vector for each passage, see `ExampleLibrary.vectors`
 *
 * The compiler reads a word in a JSON file as any string, so an import needs a cast:
 * `questions as unknown as ExampleQuestion[]`. `tests/unit/example.test.ts` checks that it holds.
 */

import type { AnswerSteps } from "@/lib/api/steps";

export interface ExampleLibrary {
  /** The embedding model. */
  model: string;
  /** Numbers in a vector. */
  dimension: number;
  /** Passages, and so vectors. */
  count: number;
  /** Every vector has length 1. */
  normalized: boolean;
  /** Where to fetch the vectors: `count * dimension` little-endian float32 values, row by row, in the order of `passages`. */
  vectors: string;
  /** The sizes the texts were cut with, in characters. */
  chunk_size: number;
  overlap: number;
  documents: ExampleDocument[];
  /** File by file, each in its own order. */
  passages: ExamplePassage[];
}

export interface ExampleDocument {
  doc_id: string;
  /** The file's name, in `src/content/example/sources/`. */
  document_name: string;
  kind: "notes" | "book" | "report" | "table";
  title: string;
  author: string;
  /** When it first came out. */
  year: number;
  /** The translation or report it was taken from, or that it was written for this example. */
  edition: string;
  /** The address it came from, or where the facts of the table can be looked up. */
  source: string;
  /** What the file holds of it, and what was changed or checked. */
  extract: string;
  chunk_count: number;
}

/** A passage as the index lab takes it, but whole instead of a `preview`. */
export interface ExamplePassage {
  chunk_id: string;
  doc_id: string;
  document_name: string;
  /** Its place in the file, from 0. */
  chunk_index: number;
  page_number: number | null;
  /** The length of `text`. */
  chars: number;
  text: string;
}

export interface ExampleQuestion {
  id: string;
  question: string;
  /** Written by hand from the passages sent on. No chat model was asked, so say that it is an example. */
  answer: string;
  /** What the numbers in the answer stand for, in the order they come. A number can stand for more than one of these. */
  citations: ExampleCitation[];
  /** The question's vector: base64 of `dimension` little-endian float32 values. */
  vector_b64: string;
  /**
   * Up to the prompt the pipeline really did all of it; the prompt is the one the product would send.
   * There are no times: they would differ with every build.
   */
  steps: AnswerSteps;
}

export interface ExampleCitation {
  /** The number in the answer: the passage's place among those sent on, from 1. */
  rank: number;
  chunk_id: string;
  /** The words in the passage that the sentence rests on, as they stand there. */
  quote: string;
}
