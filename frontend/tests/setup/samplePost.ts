import type { Post, Results } from "@/lib/findings/types";

/**
 * No finding: every number in here is invented. It has every kind of block and the awkward cases.
 */

const along = (xs: readonly number[], ys: readonly number[]) => xs.map((x, i) => ({ x, y: ys[i] }));

const FETCHED = [1, 2, 3, 5, 10, 20];

const results: Results = {
  made: {
    script: "scripts/findings/sample.py",
    on: "2026-12-24",
    commit: "uncommitted, 2026-12-24",
    seconds: 843,
    data: [
      { name: "Invented papers, development set", what: "Papers that nobody wrote, with questions that nobody asked. All of them were used.", license: "CC BY 4.0", source: "https://example.org/papers", version: "0.3" },
      { name: "Invented encyclopedia", what: "The first paragraphs of articles about nothing.", license: "CC BY-SA 3.0", source: "https://example.org/encyclopedia" },
    ],
    models: { embedding: "sentence-transformers/all-MiniLM-L6-v2", "second reading": "cross-encoder/ms-marco-MiniLM-L-6-v2" },
    settings: { overlap: 50, passages_fetched: 10, merge_constant: 60, stemming: true, distance: "cosine" },
    machine: "8 virtual processors, 16 GB of memory, no graphics card",
  },
  facts: {
    questions: 300, best_size: 500, found_best: 0.864, found_long: 0.703, long_size: 3200, best_search: "Merged, read again", lead: 5.2, slower: 38.4,
    read_again_ms: 412, vector_bytes: 1536, runs: 3, merge_constant: 60,
  },
  sweeps: {
    one: {
      title: "Answers found, by the size of a passage",
      x: { label: "Passage size", unit: "chars", log: true },
      y: { label: "The answer is among the first 5 passages", unit: "share" },
      usual: 500,
      series: [{ name: "Merged", term: "RRF", points: along([100, 200, 400, 500, 800, 1600, 3200], [0.612, 0.741, 0.842, 0.864, 0.858, 0.79, 0.703]) }],
    },
    five: {
      title: "Answers found, by how many passages each search brings",
      x: { label: "Passages fetched", unit: "count" },
      y: { label: "The answer is among them", unit: "share" },
      usual: 10,
      series: [
        { name: "Word search", term: "BM25", points: along(FETCHED, [0.51, 0.62, 0.68, 0.752, 0.83, 0.901]) },
        { name: "Meaning search", term: "vector search", points: along(FETCHED, [0.49, 0.63, 0.7, 0.774, 0.846, 0.907]) },
        { name: "Merged", term: "RRF", points: along(FETCHED, [0.55, 0.67, 0.74, 0.821, 0.893, 0.934]) },
        { name: "Merged, read again", term: "reranker", points: along(FETCHED, [0.68, 0.78, 0.83, 0.881, 0.921, 0.938]) },
        { name: "Merged, reworded", term: "multi-query", points: along(FETCHED, [0.53, 0.66, 0.75, 0.836, 0.902, 0.941]) },
      ],
    },
    apart: {
      title: "What an index finds, and how long it takes",
      x: { label: "Time per question", unit: "ms", log: true },
      y: { label: "Recall, the share of the true nearest it finds", unit: "share" },
      series: [
        { name: "Exact scan", term: "Flat", points: [{ x: 12.4, y: 1 }] },
        { name: "Clusters", term: "IVF", points: along([0.31, 0.58, 1.12, 2.2, 4.31], [0.62, 0.79, 0.91, 0.968, 0.991]) },
        { name: "Graph", term: "HNSW", points: along([0.12, 0.21, 0.38, 0.71], [0.89, 0.957, 0.984, 0.996]) },
        { name: "Compressed", term: "PQ", points: along([1.6, 1.9, 2.6], [0.71, 0.93, 0.988]) },
        { name: "Clusters + compressed", term: "IVF-PQ", points: along([0.09, 0.14, 0.27, 0.5], [0.52, 0.66, 0.74, 0.781]) },
      ],
    },
  },
  bars: {
    time: {
      title: "Time per question",
      y: { label: "Time per question", unit: "ms" },
      bars: [
        { name: "Word search", term: "BM25", value: 3.1 },
        { name: "Meaning search", term: "vector search", value: 8.4 },
        { name: "Merged", term: "RRF", value: 11.8 },
        { name: "Merged, read again", term: "reranker", value: 412 },
      ],
    },
    adds: {
      title: "What each part adds",
      y: { label: "Answers found more, in points", unit: "plain" },
      bars: [{ name: "The merge", value: 5.2 }, { name: "The second reading, with a name that takes two lines", value: 3.1 }, { name: "Other wordings", value: -0.84 }],
    },
  },
  tables: {
    few: {
      title: "Three sizes",
      columns: [{ key: "size", label: "Passage size", unit: "chars" }, { key: "found", label: "Answers found", unit: "share" }, { key: "time", label: "Time to cut", unit: "s" }],
      rows: [{ size: 200, found: 0.741, time: 95.2 }, { size: 500, found: 0.864, time: 41.7 }, { size: 3200, found: 0.7, time: "not measured" }],
    },
    wide: {
      title: "Everything that was measured",
      columns: [
        { key: "search", label: "Search", unit: "text" }, { key: "size", label: "Passage size", unit: "chars" }, { key: "passages", label: "Passages", unit: "count" },
        { key: "at1", label: "Found first", unit: "share" }, { key: "at3", label: "Among the first 3", unit: "share" }, { key: "at5", label: "Among the first 5", unit: "share" },
        { key: "at10", label: "Among the first 10", unit: "share" }, { key: "mrr", label: "MRR", unit: "plain" }, { key: "ms", label: "Time per question", unit: "ms" },
        { key: "slowest", label: "Slowest in 20", unit: "ms" }, { key: "bytes", label: "Size of the index", unit: "bytes" }, { key: "against", label: "Against word search", unit: "times" },
      ],
      rows: [
        { search: "Word search", size: 500, passages: 16129, at1: 0.51, at3: 0.68, at5: 0.752, at10: 0.83, mrr: 0.612, ms: 3.1, slowest: 9.4, bytes: 4_404_019, against: 1 },
        { search: "Meaning search", size: 500, passages: 16129, at1: 0.49, at3: 0.7, at5: 0.774, at10: 0.846, mrr: 0.6, ms: 8.4, slowest: 12.2, bytes: 24_774_144, against: 2.7 },
        { search: "Merged", size: 500, passages: 16129, at1: 0.55, at3: 0.74, at5: 0.821, at10: 0.893, mrr: 0.6591, ms: 11.8, slowest: 21, bytes: 29_178_163, against: 3.8 },
        { search: "Merged, read again by a second model", size: 500, passages: 16129, at1: 0.68, at3: 0.83, at5: 0.881, at10: 0.921, mrr: 0.77, ms: 412, slowest: 655, bytes: "the same", against: 133 },
      ],
    },
  },
};

export const post: Post = {
  slug: "sample",
  title: "Sample: how long should a passage be when the people who ask write whole sentences, and the files they ask about are as long as books?",
  answer: "Short, but not too short. With passages of {best_size:chars} the answer was among the first 5 for {found_best:share} of my questions. Every number on this page is invented.",
  date: "2026-12-24",
  topics: ["passages", "search", "time"],
  results,
  sections: [
    {
      id: "tested", title: "What I tested",
      blocks: [
        { type: "p", text: "This page is a sample. It shows how a finding looks, and *nothing in it was measured*. A real one says here what was cut, what was asked, and what stayed as it was." },
        { type: "p", text: "I took {questions:count} questions and asked each of them {runs:count} times. Only `chunk_size` changed from one run to the next. The rest stayed where this site starts: a merge constant of {merge_constant:plain}, vectors of {vector_bytes:bytes}, and word search beside meaning search." },
        { type: "note", title: "What “found” means", text: "The passage that holds the answer is among the first 5. Whether the chat model then writes a good answer is another question, and I did not ask it." },
        { type: "p", text: "I counted a question as answered when three things were true:" },
        { type: "list", numbered: true, items: ["the right file was found,", "the passage with the answer was among the first 5,", "and nothing in that passage was cut off in the middle of the sentence that says it, which happens more often than one would think when the passages are short."] },
      ],
    },
    {
      id: "result", title: "What came out",
      blocks: [
        { type: "p", text: "Passages of {best_size:chars} did best. Shorter ones lose the words around the answer, and longer ones bury it." },
        { type: "sweep", of: "one", caption: "The line rises to {found_best:share} at {best_size:chars} and falls to {found_long:share} at {long_size:chars}." },
        { type: "p", text: "Then I changed how many passages each search brings. *{best_search}* was ahead by {lead:plain} points where it counts, among the first few." },
        { type: "sweep", of: "five", caption: "With one passage the searches lie far apart. With twenty, all of them find the answer nine times out of ten." },
        { type: "note", title: "A long note right after a chart", text: "It has no paragraph before it to stand beside, so it stands beside the next one. If it is longer than that paragraph, the room under the paragraph stays empty until the next chart. A note of this length should have been a paragraph, and an author who sees it like this will probably make it one." },
        { type: "p", text: "The second reading takes {read_again_ms:ms} for a question, which is {slower:times} as long as everything before it." },
        { type: "bars", of: "time", caption: "Reading again takes far longer than searching." },
        { type: "bars", of: "adds", caption: "Other wordings made it a little worse." },
        { type: "table", of: "few", caption: "I did not measure the time for the longest passages." },
        { type: "table", of: "wide" },
        { type: "sweep", of: "apart", caption: "Lines that end at different places carry their names there. The exact scan is a single point." },
      ],
    },
    {
      id: "means", title: "What I think it means",
      blocks: [
        { type: "p", text: "A passage has to hold the answer and little else. I think that is why the line falls on both sides." },
        { type: "list", items: ["Short passages match the question well, but often stop before the answer.", "Long ones hold the answer, but their vector is about ten other things too."] },
        { type: "note", title: "Vector", text: "A list of numbers that stands for what a passage means. One vector for a long passage has to stand for all of it." },
      ],
    },
    { id: "do", title: "What I would do", blocks: [{ type: "p", text: "Start with {best_size:chars}. Change it only if your files are lists or tables, and then measure again." }] },
    { id: "wrong", title: "Where this could be wrong", blocks: [{ type: "p", text: "Everywhere: it is a sample. A real finding names its one data set and its one embedding model here, and says what another one might change." }] },
    {
      id: "try", title: "Try it yourself",
      blocks: [{ type: "try", text: "Open one of your files and cut it another way. You see at once which passages a question would find.", href: "/files", label: "Open your files" }],
    },
  ],
};
