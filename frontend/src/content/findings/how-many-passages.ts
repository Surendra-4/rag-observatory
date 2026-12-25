import type { Post, Results } from "@/lib/findings/types";
import { toFinding } from "@/lib/learn/findings";
import { learnHref } from "@/lib/learn/terms";
import file from "./how-many-passages.json";

export const post: Post = {
  slug: "how-many-passages",
  title: "How many passages should you hand to the model?",
  answer:
    "Three to five if people ask in the words of the file, and ten if they ask about something they have not read. " +
    "On Wikipedia articles, three passages (chunks) held the answer to {wikipedia_answered_with_3_size_500:share} of the questions. " +
    "On research papers they held it for only {papers_answered_with_3_size_500:share}, and ten for {papers_answered_with_10_size_500:share}.",
  head: {
    title: "Top k for RAG: how many chunks to send",
    description: "On Wikipedia articles, three chunks held the answer to {wikipedia_answered_with_3_size_500:share} of the questions. On research papers three held {papers_answered_with_3_size_500:share}, and ten {papers_answered_with_10_size_500:share}. Measured from 1 to {most_passages:count}.",
  },
  next: [
    { href: learnHref("step-sent_on"), label: "How the best few passages are kept (top k)" },
    toFinding("chunk-size"),
    toFinding("second-reading"),
  ],
  date: "2026-12-24",
  topics: ["passages", "search"],
  results: file as Results,
  sections: [
    {
      id: "tested",
      title: "What I tested: top k, the number of passages sent",
      blocks: [
        {
          type: "p",
          text: "In [retrieval-augmented generation (RAG)](rag), the search picks the passages ([chunks](chunk)) that the chat model gets to read: {passages_sent_by_default:count} on this site, unless you choose another number. It is usually called [top k](top-k). I ran the search of this site with its default settings and counted for how many questions the answer was among the passages handed over. I went from one passage to {most_passages:count}, on two public data sets:",
        },
        {
          type: "list",
          items: [
            "*Wikipedia articles*: {wikipedia_files:count} of them from SQuAD, all searched at once, with {wikipedia_questions:count} questions. People wrote each question while looking at the paragraph that answers it.",
            "*Research papers*: {papers_files:count} of them from QASPER, each searched on its own, with {papers_questions:count} questions. People asked them after seeing only the title and the abstract.",
          ],
        },
        {
          type: "p",
          text: "The passages had up to {default_size:count} characters, the size this site starts with. The other lines in the charts are one smaller and two larger sizes.",
        },
        {
          type: "p",
          text: "A passage counts as right if it holds the words that a person marked as the answer, at the place where they were marked. The same words elsewhere count as a miss, so the shares run low. Use them only to compare settings.",
        },
        {
          type: "note",
          title: "No chat model took part",
          text: "I know whether the answer was in the prompt. I do not know whether a model would have written a better answer from it.",
        },
      ],
    },
    {
      id: "result",
      title: "What came out: few are enough on Wikipedia, papers need more",
      blocks: [
        { type: "sweep", of: "wikipedia_by_passages", caption: "Most of the rise is over by the fifth passage, whatever the passage size." },
        {
          type: "p",
          text: "On the Wikipedia articles, three passages held the answer to {wikipedia_answered_with_3_size_500:share} of the questions, and five to {wikipedia_answered_with_5_size_500:share}. Going on to ten added only {wikipedia_answered_with_10_vs_5_size_500_points:plain} points, and from there to twenty {wikipedia_answered_with_20_vs_10_size_500_points:plain}.",
        },
        { type: "sweep", of: "papers_by_passages", caption: "Every line starts much lower than on Wikipedia, and climbs for longer." },
        {
          type: "p",
          text: "On the papers, three passages held the answer to fewer than four in ten questions. Ten held nearly double that: {papers_answered_with_10_vs_3_size_500_points:plain} points more, and most likely between {papers_answered_with_10_vs_3_size_500_low:plain} and {papers_answered_with_10_vs_3_size_500_high:plain} with other papers of this kind. Going on to twenty added another {papers_answered_with_20_vs_10_size_500_points:plain}. To have the answer in the prompt for four questions in five, the papers took {papers_passages_for_80_percent_size_500:count} passages. The Wikipedia articles took {wikipedia_passages_for_80_percent_size_500:count}.",
        },
        {
          type: "p",
          text: "The price is a longer prompt. On the papers, one passage came to {papers_chars_with_1_size_500:chars} on average, and each further one added about as much: {papers_chars_with_3_size_500:count} for three, {papers_chars_with_10_size_500:count} for ten and {papers_chars_with_20_size_500:count} for twenty. I took no times in this experiment.",
        },
        { type: "table", of: "papers", caption: "Research papers. Under each share stands how much text was sent." },
        { type: "sweep", of: "papers_by_characters", caption: "For the same length of prompt, the two larger sizes held fewer answers than passages of {default_size:chars}." },
        {
          type: "p",
          text: "Larger passages need a smaller number and a longer prompt. Three of the largest held the answer to {papers_answered_with_3_size_2000:share} of the questions, in {papers_chars_with_3_size_2000:chars}. Thirteen passages of {default_size:chars} are about as much text, and held {papers_answered_with_13_size_500:share}.",
        },
        {
          type: "p",
          text: "Asking for more (a larger top k) also changed what came first. When I asked for twenty passages instead of five, the first five were other passages, or stood in another order, for {papers_first_five_change_when_20_are_asked_size_500:share} of the questions on papers and {wikipedia_first_five_change_when_20_are_asked_size_500:share} of those on Wikipedia.",
        },
      ],
    },
    {
      id: "means",
      title: "What I think it means",
      blocks: [
        {
          type: "p",
          text: "Someone who writes a question beside a paragraph borrows its words, which helps the search to put that paragraph near the top. Someone who has not read the paper uses their own words, and the right passage ends up further down. So I think the way people ask may matter as much as the kind of file. My two sets differ in both, and I cannot separate them.",
        },
        {
          type: "p",
          text: "The first places move because of the merge ([reciprocal rank fusion, RRF](rrf)) in [hybrid search](hybrid-search). Word search ([BM25](bm25)) and meaning search ([vector search](vector-search)) each hand the merge their best {candidates:count} passages, or as many as you ask for, if that is more. So up to {candidates:count}, a larger number only makes the list longer. Ask for twenty, and a passage that is fifteenth on both lists then comes before one that is first on only one of them.",
        },
        {
          type: "note",
          title: "When the prompt is most of the file",
          text: "Ten of the largest passages held the answer to {papers_answered_with_10_size_2000:share} of the questions on papers. But they are {papers_chars_with_10_size_2000:chars}, and a whole paper has {papers_chars_in_a_file:count} on average. The search had little left to choose.",
        },
      ],
    },
    {
      id: "do",
      title: "What I would do",
      blocks: [
        { type: "p", text: "With passages of up to {default_size:chars}, I would start like this:" },
        {
          type: "list",
          items: [
            "*People ask in the words of the file*, as with the Wikipedia articles: three passages, or five if the prompt has room. Five came to {wikipedia_chars_with_5_size_500:chars}.",
            "*People ask about something they have not read*, as with the papers: ten. For an answer, Ask on this site goes up to eight. Those held the answer to {papers_answered_with_8_size_500:share} of the questions, in {papers_chars_with_8_size_500:chars}.",
          ],
        },
        {
          type: "p",
          text: "Then I would try the number on questions of my own, and ask again for each number I compare. The start of a long list is often not the list you get by asking for fewer.",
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
            "A model can miss an answer that is in its prompt, and a longer prompt may make that more likely. So I cannot say that ten passages give better answers than three.",
            "These are two data sets, in English, with one [embedding model](embedding-model), which reads only the beginning of the largest passages. Another model may need fewer passages, or more.",
            "I searched only {wikipedia_files:count} articles at once. In a much larger library, more passages compete, and I would expect to need a higher number.",
            "The second reading ([reranking](reranker)) was off, as it is by default. With it, a smaller number may do.",
            "I used only the development part of each data set. From QASPER I left out questions that the paper does not answer, and those answered by yes or no, a table or a picture.",
          ],
        },
      ],
    },
    {
      id: "try",
      title: "Try it yourself",
      blocks: [
        {
          type: "p",
          text: "In Ask, choose *Passages only* and ask something whose answer you know, once with five passages and once with twenty. Note the place of the first passage that holds the answer, and whether the first five stay the same.",
        },
        {
          type: "try",
          text: "Then choose *Answer*, set *Passages to read* to 3 and then to 8, and compare the two answers. That is the half I did not measure.",
          href: "/ask",
          label: "Open Ask",
        },
      ],
    },
  ],
};
