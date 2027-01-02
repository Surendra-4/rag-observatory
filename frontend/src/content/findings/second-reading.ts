import type { Post, Results } from "@/lib/findings/types";
import { toFinding } from "@/lib/learn/findings";
import { learnHref } from "@/lib/learn/terms";
import file from "./second-reading.json";

export const post: Post = {
  slug: "second-reading",
  title: "Should a second model read the best passages again, and how many of them?",
  answer:
    "For a better order, yes, and I would give this model (a reranker) ten of them. That raised the share of questions with a right passage in the first three by {wikipedia_recall_at_3_reading_10_vs_off_points:plain}, {papers_recall_at_3_reading_10_vs_off_points:plain} and {claims_recall_at_3_reading_10_vs_off_points:plain} points on my three sets of texts, and added {reading_10_ms:ms} to a search. " +
    "Twenty took longer and added little. A second reading also pushes some right passages down.",
  head: {
    title: "Is a reranker worth it in RAG?",
    description: "Reranking the best ten chunks with a cross-encoder put a right one in the first three {claims_recall_at_3_reading_10_vs_off_points:plain} to {papers_recall_at_3_reading_10_vs_off_points:plain} points more often, and added {reading_10_ms:ms}. Twenty added little.",
  },
  next: [
    { href: learnHref("step-second_reading"), label: "How a second reading works (reranking)" },
    toFinding("rank-fusion"),
    toFinding("how-many-passages"),
  ],
  date: "2026-12-24",
  topics: ["search", "second reading", "passages"],
  results: file as Results,
  chart: { at: "reading_10_ms" },
  sections: [
    {
      id: "tested",
      title: "What I tested: the search with and without a reranker",
      blocks: [
        {
          type: "p",
          text: "This site works by [retrieval-augmented generation (RAG)](rag): a search finds passages (chunks), and a chat model answers from the first few. Word search ([BM25](bm25)) and meaning search ([dense vectors](vector-search)) each make a list, and a merge ([reciprocal rank fusion](rrf)) makes one of the two (hybrid search). A second reading ([reranking](reranker)) comes after that, if it is turned on. Another model, a cross-encoder, reads the question together with each of the best passages, and sorts them again by how well they fit.",
        },
        { type: "p", text: "I asked {wikipedia_questions:count} questions of each of three sets of texts:" },
        {
          type: "list",
          items: [
            "*Wikipedia articles*: {wikipedia_files:count}, searched all together. People wrote the questions while looking at the paragraph with the answer.",
            "*Research papers*: {papers_files:count}, and each question is asked of its own paper alone. The people who asked had seen only the title and the abstract.",
            "*Research abstracts*: {claims_files:count}, searched all together. The questions here are claims, written from other papers that cite an abstract.",
          ],
        },
        {
          type: "p",
          text: "I changed how many passages are read again: none, the best {candidates:count} or the best {most_read:count}. The other settings are the ones this site starts with. Then I counted the questions with a right passage in first place, and in the first three, which is how many go to the chat model by default. *Right* means that a passage holds the words a person marked as the answer, at the place where they were marked.",
        },
        {
          type: "note",
          title: "One number for two things",
          text: "The [shortlist](candidates) sets how many passages each search hands to the merge, and how many are read again. With {most_read:count}, the merge had more to choose from too. Without a second reading that changed little: the first three on papers went from {papers_recall_at_3_off:share} to {papers_recall_at_3_merged_20:share}.",
        },
      ],
    },
    {
      id: "result",
      title: "What came out: reading ten again helped, twenty added little",
      blocks: [
        { type: "sweep", of: "gain_for_time_at_3", caption: "Each line starts with no second reading. At its middle mark ten passages are read again, and at its end twenty. The first ten bring most of the gain." },
        {
          type: "p",
          text: "With ten passages read again, more questions had a right one in the first three on all three sets: by {wikipedia_recall_at_3_reading_10_vs_off_points:plain} points on Wikipedia, {papers_recall_at_3_reading_10_vs_off_points:plain} on papers and {claims_recall_at_3_reading_10_vs_off_points:plain} on abstracts. All three gains are clear: the range in which each is likely to lie stays above 0.",
        },
        { type: "sweep", of: "gain_for_time_at_1", caption: "Wikipedia gained the most, and papers nothing clear." },
        {
          type: "p",
          text: "First place gained less evenly. On Wikipedia the share rose from {wikipedia_recall_at_1_off:share} to {wikipedia_recall_at_1_reading_10:share}, and on abstracts from {claims_recall_at_1_off:share} to {claims_recall_at_1_reading_10:share}. On papers it went from {papers_recall_at_1_off:share} to {papers_recall_at_1_reading_10:share}, which is no clear difference.",
        },
        {
          type: "table",
          of: "all",
          caption: "The mean reciprocal rank is 1 divided by the place of the first right passage, averaged over all questions. Higher is better.",
        },
        {
          type: "p",
          text: "Twenty added little. In the first three it gave {wikipedia_recall_at_3_reading_20_vs_reading_10_points:plain} points more than ten on Wikipedia, and even that may be close to nothing. On papers and abstracts there was no clear difference, and in first place there was none on any set.",
        },
        {
          type: "p",
          text: "A second reading also makes mistakes. With ten read on papers, it brought a right passage into the first three for {papers_brought_up_at_3_reading_10:count} questions, and pushed the right one out for {papers_pushed_down_at_3_reading_10:count}. On abstracts it was {claims_brought_up_at_3_reading_10:count} in and {claims_pushed_down_at_3_reading_10:count} out. On Wikipedia far fewer were lost: {wikipedia_brought_up_at_3_reading_10:count} in and {wikipedia_pushed_down_at_3_reading_10:count} out.",
        },
        {
          type: "p",
          text: "The price is time. Half of the searches took less than {search_ms:ms}. Reading ten passages again added {reading_10_ms:ms} to that, and reading twenty {reading_20_ms:ms}. Twenty is twice the reading, {papers_chars_read_20:chars} on papers instead of {papers_chars_read_10:count}, and took more than half as long again.",
        },
        {
          type: "p",
          text: "I timed {questions_timed:count} of the questions, on one server without a graphics card. The search ran in memory, and neither the network nor a chat model is in these times. So they are not the speed of the live site.",
        },
        { type: "table", of: "time" },
      ],
    },
    {
      id: "means",
      title: "What I think it means",
      blocks: [
        {
          type: "p",
          text: "Meaning search compares the question with vectors that were made before anyone asked. The second model sees the question and a passage side by side, so it can better judge whether the passage answers it or is only about the same subject. I think the gain comes from that.",
        },
        {
          type: "p",
          text: "It finds nothing new, though. It only sorts what the search gives it. On papers, a right passage was among the ten for {papers_among_10_read:share} of the questions. For the others, no order could help.",
        },
        {
          type: "p",
          text: "With twenty, a right passage was among those read for {papers_among_20_read:share}. Still, the first three held one for only {papers_recall_at_3_reading_20:share}, against {papers_recall_at_3_reading_10:share} with ten. I think a passage that the search puts far down often does not look like the answer to this model either.",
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
            "If three passages go to the chat model, I would turn a second reading on and let it read ten. That gained between {claims_recall_at_3_reading_10_vs_off_points:plain} and {papers_recall_at_3_reading_10_vs_off_points:plain} points for {reading_10_ms:ms}.",
            "I would not have it read twenty to pick three. The extra time bought no clear gain on two of the three sets.",
            "Picking ten is another matter: ten read again are the same ten in another order. With twenty read, the share with a right one in the first ten rose by {wikipedia_recall_at_10_reading_20_vs_reading_10_points:plain} points on Wikipedia and {papers_recall_at_10_reading_20_vs_reading_10_points:plain} on papers. On abstracts there was no clear difference.",
            "Where only the speed of the search counts, I would leave it off. With ten read again, a search took {search_reading_10_times_as_long:times} as long.",
            "A better order is no reason to send fewer passages. On papers, the first passage alone was now right for {papers_recall_at_1_reading_10:share} of the questions. One of the first three had been right for {papers_recall_at_3_off:share} even without a second reading.",
          ],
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
            "This is one reranker, one [embedding model](embedding-model) and only English. Another reranker may gain more, or less.",
            "This one learned from questions typed into a web search (MS MARCO). Questions unlike those may gain less.",
            "The {wikipedia_questions:count} questions of each set were drawn at random from a larger number. A gain of a point or two can be chance.",
            "The same answer at another place in a file counts as a miss. So some passages that were pushed out may have made room for others that are as good. It also keeps the shares low: use them only to compare settings.",
            "I tried ten and twenty. I do not know what five would do, or fifty.",
            "No chat model took part. Passages in a better order are not yet a better answer.",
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
          text: "Ask something about your own files. Press *How this answer was made* under the answer and open *Second reading*. It shows which passages moved, and how far. If you run the server yourself, it also shows how long that took. Look for one that fell and should not have.",
          href: "/ask",
          label: "Ask your files",
        },
        {
          type: "p",
          text: "If that step did not run, its line says why. Where it is only switched off, the admin can turn it on in Settings, under *Search*. *Shortlist* there says how many passages are read again. Ask the same question with {candidates:count} and with {most_read:count}, and watch the first three.",
        },
      ],
    },
  ],
};
