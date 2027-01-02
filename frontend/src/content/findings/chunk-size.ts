import type { Post, Results } from "@/lib/findings/types";
import { toFinding } from "@/lib/learn/findings";
import { learnHref } from "@/lib/learn/terms";
import file from "./chunk-size.json";

/** What the papers are, said where the test is described and under the figure of the mail. */
const PAPERS = "*Research papers*: {papers_files:count} papers with {papers_questions:count} questions from the data set QASPER.";

export const post: Post = {
  slug: "chunk-size",
  title: "What chunk size should you choose?",
  answer:
    "About {default_size:chars}, if you hold the length of the prompt fixed. In {prompt_of_3000:chars} from a research paper, passages (chunks) of {default_size:count} held the answer to {papers_in_3000_chars_merged_size_500:share} of my questions, " +
    "and passages of {largest_size:count} to {papers_in_3000_chars_merged_size_3000:share}. If you send five passages of any length, large ones win: {papers_recall_at_5_merged_size_3000:share} against {papers_recall_at_5_merged_size_500:share}.",
  head: {
    title: "What is the best chunk size for RAG?",
    description: "About {default_size:chars}, if the length of the prompt is fixed. Chunk sizes from {smallest_size:count} to {largest_size:count}, and chunk overlap, measured on Wikipedia and on research papers.",
  },
  next: [
    { href: learnHref("step-cut"), label: "How a file is cut into passages (chunking)" },
    toFinding("how-many-passages"),
    toFinding("rank-fusion"),
  ],
  date: "2026-12-24",
  topics: ["passages", "search"],
  results: file as Results,
  chart: { of: "papers_in_a_prompt" },
  // The same five numbers as the line of the chart above, in a chart of the results that is about them alone.
  mailed: { of: "papers_in_a_prompt_by_search", source: PAPERS },
  sections: [
    {
      id: "tested",
      title: "What I tested: chunk size and overlap",
      blocks: [
        {
          type: "p",
          text: "In [retrieval-augmented generation (RAG)](rag), a passage (a [chunk](chunk)) is the piece of a file that a search finds and the chat model reads. This site cuts files into passages of up to {default_size:chars}. I cut the same files at other sizes, from {smallest_size:count} to {largest_size:chars}, and asked the same questions each time.",
        },
        {
          type: "list",
          items: [
            "*Wikipedia*: {wikipedia_files:count} articles, searched all at once, with {wikipedia_questions:count} questions from the data set SQuAD.",
            `${PAPERS} Each question is asked of its own paper alone.`,
          ],
        },
        {
          type: "p",
          text: "Everything else stayed as this site has it: word search ([BM25](bm25)) and meaning search ([dense vectors](vector-search)), merged into one list (hybrid search with [reciprocal rank fusion](rrf)). A passage is right if it holds the words that a person marked as the answer, at the place where they were marked. That is strict, so use the shares only to compare sizes.",
        },
        {
          type: "p",
          text: "I counted in two ways. One takes the first five passages, however long they are. The other fills a prompt with passages in their order, so that every size gets the same number of characters.",
        },
        {
          type: "p",
          text: "The range in brackets after a difference shows how far it could move with other files of the same kind. Where it includes zero, there is no clear difference.",
        },
      ],
    },
    {
      id: "result",
      title: "What came out: large passages lose at the same prompt length",
      blocks: [
        { type: "sweep", of: "papers_at_5", caption: "Research papers, five passages of each size. The larger the passages, the more often one of them holds the answer." },
        {
          type: "p",
          text: "With five passages of each, large ones won on the papers. But five of {largest_size:chars} are more than six times as much text as five of {default_size:count}, and more than half of an average paper. On Wikipedia, where they are a tiny part of what is searched, the same step made no clear difference ({wikipedia_recall_at_5_size_3000_vs_default_points:plain} points, {wikipedia_recall_at_5_size_3000_vs_default_low:plain} to {wikipedia_recall_at_5_size_3000_vs_default_high:plain}).",
        },
        { type: "sweep", of: "papers_in_a_prompt", about: "Prompt of 3,000", caption: "The same papers and questions, in prompts of four lengths. Beyond passages of {default_size:chars}, every line falls." },
        {
          type: "p",
          text: "With the same length of prompt, the order reverses. On Wikipedia too: in {prompt_of_3000:chars}, passages of {default_size:count} held the answer to {wikipedia_in_3000_chars_merged_size_500:share} of the questions, and passages of {largest_size:count} to {wikipedia_in_3000_chars_merged_size_3000:share}. From two thousand characters up, passages did clearly worse than the usual ones on both sets, at every length of prompt I tried.",
        },
        {
          type: "p",
          text: "Below the usual size, it depends on the prompt. In a short one of {prompt_of_1500:chars}, smaller was better on Wikipedia: {wikipedia_in_1500_chars_merged_best_size:chars} by {wikipedia_in_1500_chars_merged_best_vs_default_points:plain} points ({wikipedia_in_1500_chars_merged_best_vs_default_low:plain} to {wikipedia_in_1500_chars_merged_best_vs_default_high:plain}). On papers there was no clear difference ({papers_in_1500_chars_size_200_vs_default_points:plain} points for {smallest_size:chars}, {papers_in_1500_chars_size_200_vs_default_low:plain} to {papers_in_1500_chars_size_200_vs_default_high:plain}). At {prompt_of_3000:chars}, smaller sizes came within a point of the usual one, and at {prompt_of_12000:count} the smallest did worse on both sets.",
        },
        { type: "table", of: "wikipedia_overlap", caption: "On Wikipedia. The last two columns say how often the answer was in the first five passages, and in a prompt of {prompt_of_3000:chars}." },
        {
          type: "p",
          text: "The overlap, or [chunk overlap](overlap), is the text that a passage repeats from the one before it. Leaving out the usual {default_overlap:count} made no clear difference. Repeating a quarter of each passage gained {wikipedia_size_500_overlap_125_recall_at_5_vs_default_overlap_points:plain} points in the first five ({wikipedia_size_500_overlap_125_recall_at_5_vs_default_overlap_low:plain} to {wikipedia_size_500_overlap_125_recall_at_5_vs_default_overlap_high:plain}) and {wikipedia_size_500_overlap_125_in_3000_chars_vs_default_overlap_points:plain} in the prompt ({wikipedia_size_500_overlap_125_in_3000_chars_vs_default_overlap_low:plain} to {wikipedia_size_500_overlap_125_in_3000_chars_vs_default_overlap_high:plain}). Repeating half gained {wikipedia_size_500_overlap_250_recall_at_5_vs_default_overlap_points:plain} in the first five ({wikipedia_size_500_overlap_250_recall_at_5_vs_default_overlap_low:plain} to {wikipedia_size_500_overlap_250_recall_at_5_vs_default_overlap_high:plain}) and nothing clear in the prompt, and made nearly twice as many passages.",
        },
      ],
    },
    {
      id: "means",
      title: "What I think it means",
      blocks: [
        {
          type: "p",
          text: "A smaller passage is less likely to hold the answer, but more of them fit into the prompt, from more places in the file. Counting passages shows only the first effect, and counting characters shows both.",
        },
        { type: "sweep", of: "read_by_the_model", caption: "Up to a thousand characters, the model reads nearly everything. At {largest_size:chars}, it reads less than half." },
        {
          type: "p",
          text: "The [embedding model](embedding-model) reads the first {tokens_read_by_the_model:count} [tokens](token) of a passage and stops. Meaning search cannot see the rest.",
        },
        {
          type: "p",
          text: "The results on Wikipedia fit this. From {default_size:count} to {largest_size:chars}, meaning search fell from {wikipedia_recall_at_5_meaning_size_500:share} to {wikipedia_recall_at_5_meaning_size_3000:share} in the first five. Word search reads every word, and rose from {wikipedia_recall_at_5_words_size_500:share} to {wikipedia_recall_at_5_words_size_3000:share}. But one vector for many subjects may also be vague, and I did not test the two apart. On papers meaning search still gained, I think because five passages there are so much of the paper.",
        },
      ],
    },
    {
      id: "do",
      title: "What I would do",
      blocks: [
        {
          type: "list",
          numbered: true,
          items: [
            "Decide first how many characters of passages the prompt may hold, and compare sizes at that length.",
            "Start at {default_size:chars}. In prompts of {prompt_of_3000:chars} and more, no other size was as much as a point better on either set.",
            "For a shorter prompt, try {smallest_size:count} to {wikipedia_in_1500_chars_merged_best_size:chars}, and send more passages to fill it. That clearly helped on Wikipedia, but not clearly on papers.",
            "Before going past a thousand characters, look up how much your embedding model reads.",
            "Keep a small overlap, such as the {default_overlap:chars} here. A quarter of the passage gained less than a point, for about a fifth more passages.",
          ],
        },
        {
          type: "note",
          title: "What small passages cost",
          text: "A million characters of text make {passages_per_million_chars_size_500:count} passages at {default_size:chars} and {passages_per_million_chars_size_200:count} at {smallest_size:count}, each with its vector. I give no times, because the computer was never quiet enough to measure them.",
        },
      ],
    },
    {
      id: "wrong",
      title: "Where this could be wrong",
      blocks: [
        {
          type: "list",
          items: [
            "This is one embedding model, in English, without a second reading ([reranking](reranker)). A model that reads further may do better with long passages.",
            "The questions about Wikipedia were written with the paragraph in view and share its words, which helps word search. Those about papers are closer to real ones, but with only {papers_questions:count} the ranges are wide.",
            "I tried {wikipedia_sizes_tried:count} sizes on Wikipedia and {papers_sizes_tried:count} on papers. The overlap I changed only on Wikipedia and at one size. Even without it, {wikipedia_size_500_overlap_0_answer_whole:share} of the answers there stood whole in a passage. Longer answers may need it more.",
            "No chat model took part. A small passage can hold the words of an answer without the lines that explain them.",
          ],
        },
      ],
    },
    {
      id: "try",
      title: "Try it yourself",
      blocks: [
        {
          type: "try",
          text: "Open one of your files and then its step *Cut into passages*, and press *Try another cut*. Change the passage size and the overlap, and watch whether each passage can still be understood without its neighbours.",
          href: "/files",
          label: "Open your files",
        },
        {
          type: "p",
          text: "Whoever runs the server sets the size that searches use. If that is you, change it, add a file again, and ask the same questions. With smaller passages, send more of them.",
        },
      ],
    },
  ],
};
