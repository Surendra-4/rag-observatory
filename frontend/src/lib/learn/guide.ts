/**
 * The lab guide: six small experiments on a person's own files, from adding the first one to benchmarking two indexes.
 * What was found "in our test" is in `measured.ts`.
 */

import { MEASURED } from "./measured";

/** Where an experiment takes place. */
const ROOMS = {
  files: { name: "Files", href: "/files" },
  ask: { name: "Ask", href: "/ask" },
  indexes: { name: "Indexes", href: "/indexes" },
} as const;

export type Experiment = {
  id: string;
  title: string;
  room: (typeof ROOMS)[keyof typeof ROOMS];
  /** What you will learn, in one sentence. */
  learn: string;
  /** What to do, in order: two or three steps. Words in quotation marks are the names of things on the page. */
  steps: readonly string[];
  /** What to look out for. */
  notice: string;
};

/** The most characters of each text: of every step for `steps`. */
export const GUIDE_LIMITS = { title: 45, learn: 110, steps: 150, notice: 260 } as const;

/** In the order to do them: the later ones use what the earlier ones made. */
export const LAB_GUIDE: readonly Experiment[] = [
  {
    id: "first-file",
    title: "See how a file is cut",
    room: ROOMS.files,
    learn: "A search looks through short passages (chunks) cut from a file, never through the file as a whole.",
    steps: [
      "Add a file you know well. A manual or a report of a few pages is enough.",
      "Open the file. Under “How it was cut”, read three passages in a row.",
      "Open the step “Cut into passages”, press “Try another cut” and set the size to 200 characters.",
    ],
    notice: "Within a page, each passage begins with the last words of the one before, unless the overlap is 0. At 200 characters there are two to three times as many passages as at 500, and some no longer say what they are about.",
  },
  {
    id: "answer-to-source",
    title: "Follow an answer to its source",
    room: ROOMS.ask,
    learn: "An answer is written from a few passages, and you can check every one of them.",
    steps: [
      "Ask something you know the file answers. If this server has no chat model, choose “Passages only” and read what comes up.",
      "Press a number in the answer and read the passage it leads to.",
      "Press “Show the steps” under the answer, open “Answer” and read “The prompt”.",
    ],
    notice: "The passages in the prompt are all that the chat model was given of your files. When the right passage is not among them, the answer cannot come from your files.",
  },
  {
    id: "two-wordings",
    title: "Ask in the file’s words, then in your own",
    room: ROOMS.ask,
    learn: "Word search and meaning search find different things, which is why both are used (hybrid search).",
    steps: [
      "Pick one fact in your file. Ask about it with the words the file uses, such as a name or a number.",
      "Ask about the same fact again, in words the file does not use.",
      "Both times, press “Show the steps” and look for the passage under “Word search” and under “Meaning search”.",
    ],
    notice: "With the file’s own words, word search should have the passage near the top. With yours it can miss it while meaning search still has it. Then see where the merge puts it.",
  },
  {
    id: "first-index",
    title: "Build your first index",
    room: ROOMS.indexes,
    learn: "An index saves work by skipping passages, and it can miss what it skips.",
    steps: [
      "Under “Build an index”, choose “Clusters” (IVF) and press “Build”.",
      "Under “Try a question”, open “Settings”, set “Cells searched” to 1 and ask something about your files.",
      "Compare the list with the exact scan beside it, then look at the cells on the map.",
    ],
    notice: "A passage marked as missed can be very close to the question. It was skipped because the center of its cell is not the nearest one.",
  },
  {
    id: "one-setting",
    title: "Change one setting and measure",
    room: ROOMS.indexes,
    learn: "One setting moves an index from fast with many misses to slow with none.",
    steps: [
      "Run “Benchmark” on your Clusters index with 1 cell searched (nprobe). Note “Recall” and “Compared”.",
      "Do the same with more cells, such as 2, 4 and 8, and at the end with all of them.",
    ],
    notice: `Recall rises fast at first and then slowly. ${MEASURED.cellByCell} Searching all cells misses nothing, and saves nothing either.`,
  },
  {
    id: "two-indexes",
    title: "Benchmark two indexes",
    room: ROOMS.indexes,
    learn: "Which index is best depends on how many vectors there are and how many misses you accept.",
    steps: [
      "Build a second index, “Graph” (HNSW), and run “Benchmark” on both with the same questions.",
      "Under “Under load”, press “Start the stress test” with 20,000 made-up vectors. Building the graph for them can take a minute or more.",
    ],
    notice: `On your own files the exact scan is already instant, so neither index saves time you would notice. ${MEASURED.graphBesideScan}`,
  },
];
