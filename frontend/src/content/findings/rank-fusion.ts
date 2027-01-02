import type { Post, Results } from "@/lib/findings/types";
import { toFinding } from "@/lib/learn/findings";
import { learnHref } from "@/lib/learn/terms";
import file from "./rank-fusion.json";

export const post: Post = {
  slug: "rank-fusion",
  title: "Is reciprocal rank fusion actually useful? I removed it and tried retrieval without it",
  answer:
    "Yes: you cannot know beforehand which single search will do better, and on Wikipedia the wrong one had the answer in its first three passages {wikipedia_recall_at_3_merged_vs_meaning_points:plain} points less often than the merge of both (hybrid search). " +
    "The merge was never clearly worse there than the better one. It can cost first place: on Wikipedia, {wikipedia_recall_at_1_merged:share} against {wikipedia_recall_at_1_words:share} with word search (BM25) alone.",
  head: {
    title: "BM25 vs vector vs hybrid search (RRF)",
    description: "BM25 had the answer in its first three for {wikipedia_recall_at_3_words:share} of Wikipedia questions, vector search for {wikipedia_recall_at_3_meaning:share}, hybrid search (RRF) for {wikipedia_recall_at_3_merged:share}. But RRF can cost first place.",
  },
  next: [
    { href: learnHref("step-merge"), label: "How the two lists are merged (RRF)" },
    toFinding("second-reading"),
    toFinding("how-many-passages"),
  ],
  date: "2026-12-24",
  topics: ["search", "merging"],
  results: file as Results,
  sections: [
    {
      id: "tested",
      title: "What I tested: hybrid search against each search alone",
      blocks: [
        {
          type: "p",
          text: "In [retrieval-augmented generation (RAG)](rag), a search comes before the answer. This site searches twice for every question and merges the results, which is called [hybrid search](hybrid-search). Word search ([BM25](bm25)) ranks passages (chunks) by the words they share with the question, meaning search ([vector search](vector-search) over dense vectors) by how similar they are in meaning. The merge ([reciprocal rank fusion, RRF](rrf)) makes one list of the two. It looks only at places: a passage gets 1 / ({merge_constant:count} + its place) from each list it is on, and the highest sum comes first.",
        },
        {
          type: "p",
          text: "I took the merge out and asked each search alone the same questions. I also tried a simple replacement, which is not part of the site: one passage from each search in turn, meaning search first. Everything else stayed at the defaults here: passages of up to about {default_size:chars}, the best {candidates:count} from each search, no second reading ([reranking](reranker)). I asked three sets of files:",
        },
        {
          type: "list",
          items: [
            "*Wikipedia articles* (SQuAD): {wikipedia_questions:count} questions to {wikipedia_files:count} articles at once, from people who had the paragraph in front of them.",
            "*Research papers* (Qasper): {papers_questions:count} questions, each to one of {papers_files:count} papers, from people who had seen only its title and abstract.",
            "*Research abstracts* (SciFact): {claims_questions:count} claims, each to be matched with its evidence among {claims_files:count} abstracts.",
          ],
        },
        {
          type: "p",
          text: "A passage counts as right only if it holds the words that a person marked as the answer, at the place they marked. So the shares run low, and only serve to compare one search with another. I call a difference clear if nearly all random redraws of the files agree on who is ahead.",
        },
      ],
    },
    {
      id: "result",
      title: "What came out: the merge kept up with the better search",
      blocks: [
        {
          type: "sets",
          of: [{ bars: "wikipedia_at_3", name: "Wikipedia articles" }, { bars: "papers_at_3", name: "Research papers" }, { bars: "claims_at_3", name: "Research abstracts" }],
          caption: "Word search is far ahead of meaning search on Wikipedia, and a little behind it on the other two sets. The merge keeps up with the better one on each.",
        },
        {
          type: "p",
          text: "On Wikipedia, word search alone would have been enough for the first three. On the papers, meaning search found more there, but not clearly. On the abstracts, meaning search was clearly ahead in the first ten. The merge kept up with the better one each time, and in the first ten it found more than either on all three sets.",
        },
        {
          type: "table",
          of: "all",
          caption: "*In turns* takes one passage from each search alternately. The last column is 1 divided by the place of the first right passage, averaged over the questions.",
        },
        {
          type: "p",
          text: "First place is where the merge costs something. On Wikipedia, the difference to word search alone was {wikipedia_recall_at_1_merged_vs_words_points:plain} points (between {wikipedia_recall_at_1_merged_vs_words_low:plain} and {wikipedia_recall_at_1_merged_vs_words_high:plain}). On the other two sets I saw no clear loss.",
        },
        {
          type: "p",
          text: "Taking passages in turns did as well in the first three: the formula was clearly ahead on none of the sets. For first place it was, on Wikipedia and the papers. Turns always begin with the same search, whether or not it is the better one.",
        },
        {
          type: "sweep",
          of: "wikipedia_rare_words_at_3",
          caption: "On Wikipedia. With none of the rare words in the right passage, the merge is below meaning search. With two or three, it is below word search.",
        },
        {
          type: "p",
          text: "I also took the questions with at least {rarest_words:count} words to search for, and counted how many of the rarest {rarest_words:count} are in the right passage. On Wikipedia it was none for only {wikipedia_sharing_0_of_all:share}, on the papers for {papers_sharing_0_of_all:share}. For those on the papers, meaning search alone had the answer in its first three {papers_sharing_0_recall_at_3_meaning:share} of the time and the merge {papers_sharing_0_recall_at_3_merged:share}, a difference of {papers_sharing_0_recall_at_3_merged_vs_meaning_points:plain} points (between {papers_sharing_0_recall_at_3_merged_vs_meaning_low:plain} and {papers_sharing_0_recall_at_3_merged_vs_meaning_high:plain}). On the other two sets the merge was behind as well, but on Wikipedia not clearly.",
        },
        {
          type: "sweep",
          of: "wikipedia_constant_at_3",
          caption: "On Wikipedia. With {candidates:count} passages from each search, the share hardly moves once the constant is above {both_beats_first_from_constant_10_candidates:count}. With {most_candidates:count}, that comes later.",
        },
        {
          type: "p",
          text: "Raising the constant, the {merge_constant:count} in the formula (usually called [k](rrf-k)), to {largest_constant:count} changed no share in the table above. Lowering it to {smallest_constant:count} gained {wikipedia_recall_at_3_constant_1_candidates_10_vs_default_points:plain} points in the first three on Wikipedia (between {wikipedia_recall_at_3_constant_1_candidates_10_vs_default_low:plain} and {wikipedia_recall_at_3_constant_1_candidates_10_vs_default_high:plain}), and made no clear difference on the other two sets.",
        },
      ],
    },
    {
      id: "means",
      title: "What I think it means",
      blocks: [
        {
          type: "p",
          text: "The merge rewards agreement. With {candidates:count} passages from each search and a constant of {both_beats_first_from_constant_10_candidates:count} or more, a passage that is last on both lists comes before one that is first on only one. Beyond that, a higher constant has almost nothing left to change.",
        },
        {
          type: "p",
          text: "That explains the losses. On Wikipedia, {wikipedia_on_both_lists:count} of the {candidates:count} passages were on both lists on average. A right passage that only one search found has to queue behind all of those, even if that search had it first. Where only one search had the answer in its first three, the merge kept it there about half of the time on the papers, and about two times in three on the other sets.",
        },
        {
          type: "p",
          text: "What the merge buys is that I do not have to choose. Which search did better depended on the files, and on whether a question used the words of the passage. Nobody knows that until the passage is found.",
        },
      ],
    },
    {
      id: "do",
      title: "What I would do",
      blocks: [
        {
          type: "list",
          items: [
            "Keep both searches and merge them, unless a test with questions about my own files shows one search clearly ahead.",
            "Try a small constant. A constant of {smallest_constant:count} was never clearly worse here than the usual {merge_constant:count}.",
            "Compare the merge with each search alone where only the first result counts.",
            "Take passages in turns if only the first three matter and the formula is not at hand.",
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
            "The Wikipedia questions share the words of the paragraph they were written from. That flatters word search, so I would not call it better in general.",
            "I used one [embedding model](embedding-model), one passage size and only English. A stronger model could move the balance towards meaning search.",
            "The papers and the abstracts have few questions, and I left out Qasper’s larger training set. A real difference of two points would not show as clear there.",
            "I trust the abstracts least: between two runs that differed only in how passages overlap, some of their results changed from clear to unclear or back.",
            "The second reading (reranking) was off. It sorts the merged list again, so it could change who comes first.",
            "No chat model took part. A passage that was found can still be misread.",
            "I took no times in this experiment.",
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
          text: "Ask about one fact twice, in the file’s words and in your own. Each time, press *How this answer was made* under the answer and open *Merge*. See how far a passage fell that only one search found. If you run your own copy of this site, lower the *Merging constant* in Settings and ask again.",
          href: "/ask",
          label: "Open the Ask room",
        },
      ],
    },
  ],
};
