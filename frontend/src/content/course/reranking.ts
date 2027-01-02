import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "reranking",
  line: "Search returns more passages than the model should read, so something has to choose. You can rerank them, drop near-copies, reorder them or trim them.",
  able: "tell whether a second reading, MMR or a shorter prompt is worth what it costs.",
  head: {
    title: "Reranking in RAG: cross-encoders, MMR, order",
    description: "What happens between the search and the prompt in RAG: reranking with a cross-encoder or an LLM, MMR for variety, lost in the middle, context compression.",
  },
  about: "reranker",
  sections: [
    {
      id: "second-reader",
      title: "A second reader: the cross-encoder",
      blocks: [
        {
          type: "p",
          text: "A passage’s vector was made before anyone asked anything, so it says what the passage is about, but not whether it answers your question. A *reranker* (or *cross-encoder*) reads the question and passage together. [A 2019 paper](https://arxiv.org/abs/1901.04085) did this with a language model.",
        },
        { type: "example", question: "water", citation: 3, text: "From [the example on the home page](/#example). After merging, this passage was {example/water/merged}, below the three that are sent. The second reader moved it to {example/water/reread}, so the answer could use it." },
        { type: "step", id: "second_reading" },
        {
          type: "table",
          title: "How often a right passage was among the first three",
          head: ["Files", "Not read again", "Ten read again", "Twenty read again"],
          rows: [
            ["Wikipedia articles", "{second-reading/wikipedia_recall_at_3_off:share}", "{second-reading/wikipedia_recall_at_3_reading_10:share}", "{second-reading/wikipedia_recall_at_3_reading_20:share}"],
            ["Research papers", "{second-reading/papers_recall_at_3_off:share}", "{second-reading/papers_recall_at_3_reading_10:share}", "{second-reading/papers_recall_at_3_reading_20:share}"],
            ["Research abstracts", "{second-reading/claims_recall_at_3_off:share}", "{second-reading/claims_recall_at_3_reading_10:share}", "{second-reading/claims_recall_at_3_reading_20:share}"],
          ],
          caption: "From the finding *Should a second model read the best passages again, and how many of them?*, with {second-reading/wikipedia_questions:count} questions on each. The first ten bring most of the gain.",
        },
        {
          type: "p",
          text: "It finds nothing new. On the papers, only {second-reading/papers_among_10_read:share} of questions had a right passage among the ten to begin with. It makes mistakes too. It moved a right passage into the first three for {second-reading/papers_brought_up_at_3_reading_10:count} questions, and out of them for {second-reading/papers_pushed_down_at_3_reading_10:count}.",
        },
        {
          type: "ways",
          ways: [
            { name: "A second reader", term: "cross-encoder", text: "A small model that reads your question with each of the best few passages and sorts them again. It is too slow to run on all of them.", costs: "In the experiment, {second-reading/reading_10_ms:ms} for ten passages, on top of a search of {second-reading/search_ms:ms}." },
            { name: "A smaller second reader", term: "TinyBERT cross-encoder", text: "Does the same with a much smaller model. How much it finds has not been measured here.", costs: "{reader/small:s} of processor time for ten passages, where the usual one takes about {reader/usual:s}, in a test on this site’s server in December 2026." },
          ],
        },
        { type: "note", title: "It has a limit too", text: "It reads {second-reading/tokens_read_by_the_reranker:count} tokens, question included, so a longer passage is judged on its start." },
        {
          type: "sum",
          costs: "A second reading costs time on every question, and more for each passage it reads.",
          without: "Skip it when speed matters most. If the right passage is never found, fix the search instead.",
          here: either("", "In Build, [Second reading](build:second_reading) has both readers, though only the larger has been measured, in English."),
        },
      ],
    },
    {
      id: "chat-model",
      title: "A chat model as the reader: LLM reranking",
      blocks: [
        {
          type: "p",
          text: "You can also rerank with the chat model you already use.",
        },
        {
          type: "ways",
          ways: [
            { name: "One by one", term: "pointwise", text: "It is shown the question with one passage and says how well they fit. This is done for each passage, and the scores make the order.", costs: "A call for every passage." },
            { name: "The chat model sorts them", term: "LLM reranking", text: "It gets the best passages as a numbered list (*listwise*) and returns [the numbers in a new order](https://arxiv.org/abs/2304.09542).", costs: "One call, with all of those passages in it." },
            { name: "A service", term: "reranking API", text: "Several companies [sell a second reading by the call](https://developers.llamaindex.ai/python/framework/module_guides/querying/node_postprocessors/node_postprocessors/).", costs: "Money, and one more company that reads your passages and your questions." },
          ],
        },
        {
          type: "p",
          text: "A chat model can follow a wish such as “newest first”, but it answers in words, and a number can go missing or show up twice. Check the list, and keep the old order if it is broken. It also only gives places, so you cannot tell whether even the top passage is any good.",
        },
        {
          type: "sum",
          costs: "A chat model as reader costs a call before the answer, and you pay for all those passages twice.",
          without: "Try a small reader first. It is faster, costs nothing per call and scores each passage.",
          here: either("No chat model sorts the passages on this site.", "No chat model sorts the passages here. In Build, “The chat model sorts them” is in the stage [Second reading](build:second_reading)."),
        },
      ],
    },
    {
      id: "variety",
      title: "Not the same thing twice: MMR",
      blocks: [
        {
          type: "p",
          text: "The best passage often has a near-twin, from another version of the file or a repeated paragraph. It takes up a place and adds nothing.",
        },
        {
          type: "p",
          text: "*Maximal marginal relevance* (MMR), [a method from 1998](https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf), takes the best passage first. Each next one is scored by how well it fits minus how alike it is to those already taken, with a weight to balance the two.",
        },
        {
          type: "table",
          of: "sums",
          title: "Which passage comes second?",
          head: ["Passage", "Fits the question", "Like the first", "Worth"],
          rows: [
            ["The twin of the first", "0.80", "0.95", "0.275"],
            ["One on another side of the matter", "0.60", "0.20", "0.360"],
          ],
          caption: "Worked out with made-up numbers and a weight of 0.7 for the fit: 0.7 times the first number, less 0.3 times the second. By the fit alone the twin would come next. Here the other one does.",
        },
        {
          type: "sum",
          costs: "MMR needs no model and hardly any time, but a right passage that resembles another right one can fall out.",
          without: "Skip it for single-fact questions, where the second-best passage beats a different one.",
          here: either("This site sends the top of the ranking, near-twins and all.", "This site sends the top of the ranking, near-twins and all. Build’s [What is sent](build:sent) has “Not the same thing twice”."),
        },
      ],
    },
    {
      id: "order",
      title: "What stands first: the order in the prompt",
      blocks: [
        {
          type: "p",
          text: "A chat model does not read all of a long prompt equally well, so it matters in what order the passages stand (context ordering). [A 2023 study](https://arxiv.org/abs/2307.03172) moved the passage with the answer around and found models missed it more often in the middle than at either end. This is called *lost in the middle*.",
        },
        {
          type: "table",
          of: "words",
          title: "Five passages in three orders",
          head: ["Order", "How they stand"],
          rows: [
            ["Best first", "1 · 2 · 3 · 4 · 5"],
            ["Both ends", "1 · 3 · 5 · 4 · 2"],
            ["As in the file", "2 · 5 · 1 · 4 · 3"],
          ],
          caption: "Made up for this page. A number is the place of a passage in the ranking: with “both ends”, the best stands first, the second best last, and the least sure in the middle. “As in the file” goes by where they stand there.",
        },
        {
          type: "p",
          text: "File order has its use. Passages from one chapter read as they were written, so no step comes before the one it builds on.",
        },
        { type: "note", title: "How long is long?", text: "Three passages of {second-reading/default_size:chars} make a short prompt with hardly any middle. The study used long prompts and the models of its year, so test it on yours." },
        {
          type: "sum",
          without: "With a handful of short passages, leave them in the order of the ranking.",
          here: either("Here the best passage stands first.", "Here the best passage stands first. In Build, the stage [What is sent](build:sent) has all three of these orders, under “In what order”."),
        },
      ],
    },
    {
      id: "shorter",
      title: "Shorter passages: context compression",
      blocks: [
        {
          type: "p",
          text: "Often only one sentence of a passage matters. The rest costs tokens and can mislead, so you can trim passages to the question.",
        },
        {
          type: "ways",
          ways: [
            { name: "Only the sentences that fit", term: "extractive compression", text: "Each sentence is held against the question, and the best are kept. What is sent stands in the file word for word, so it can be cited.", costs: "A second reading of every sentence." },
            { name: "A summary", term: "abstractive compression", text: "A model summarises the passages. It can combine them, it can get them wrong, and citations then point to words that are in no file.", costs: "Another call, or a model trained for it." },
          ],
        },
        {
          type: "p",
          text: "[One paper](https://arxiv.org/abs/2310.04408) reports texts cut to 6% of their length, and [another](https://arxiv.org/abs/2310.06839) compresses the prompt itself. The risk is that a condition like “unless one side objects” gets dropped.",
        },
        {
          type: "p",
          text: "There are two simpler ways too. Use smaller passages ([Size and overlap](/learn/chunking#size)), or fill the prompt up to a length (*context budget*) instead of a number of passages.",
        },
        {
          type: "sum",
          costs: "Trimming costs time or a call before every answer, and now and then the half sentence that mattered.",
          without: "Trimming is not worth it for three passages. Think about it at twenty, or when tokens are expensive.",
          here: either("Here passages are sent whole.", "Passages are sent whole, in a pipeline from Build too. There, “An amount of text” in the stage [What is sent](build:sent) fills the prompt up to a length with whole passages."),
        },
      ],
    },
    {
      id: "start",
      title: "Where to start",
      blocks: [
        {
          type: "list",
          numbered: true,
          items: [
            "Take questions that got a bad answer and see where the right passage ranked. If it was not found at all, go back to [the search](learn:step-meaning_search).",
            "If it was found but ranked too low, rerank the best ten. In the experiment here that was worth {second-reading/claims_recall_at_3_reading_10_vs_off_points:plain} to {second-reading/papers_recall_at_3_reading_10_vs_off_points:plain} points in the first three.",
            "If passages say the same thing twice, look for copies [among the files](/learn/ingestion#twice) before you reach for MMR.",
            "Only then change how many you send, and the order last.",
          ],
        },
      ],
    },
  ],
  leavesOut: [
    "How passages are found, how many are sent, and a limit below which none is: [Searching](learn:step-sent_on).",
    "How the piece around a passage is sent with it: [Search small, send large](/learn/chunking#small-large).",
    "What the chat model is told to do with them: [The prompt](learn:step-prompt).",
  ],
  tryIt: either(
    {
      text: "In Ask, press “How this answer was made” under an answer, open “Merge” and rank the first passages yourself. If the admin has turned on the second reading, its step shows which passages moved, and how far. Did anything drop that should not have?",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "In [Ask](/ask), press “How this answer was made”, open “Merge” and rank the first passages yourself. Then in Build choose “A second reader” under “Second reading”, ask the same question and press “Compare”. Did anything drop that should not have?",
      href: stageHref("second_reading"),
      label: "Go to Build",
    },
  ),
  build: "There you can set the second reader, how much is sent, near-copies, neighbouring text and order.",
  measured: {
    by: ["second-reading", "how-many-passages"],
    not: "A chat model as the reader, MMR, the order in the prompt and shortening have not been measured here. And no chat model took part in the experiments: a better order of passages is not yet a better answer.",
  },
};
