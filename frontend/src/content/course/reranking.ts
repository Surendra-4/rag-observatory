import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "reranking",
  line: "A search brings more passages than the chat model should read. This chapter is about the choice between them: who reads the best ones again, which of two alike is left out, in what order they are sent, and how much of each.",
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
          text: "Meaning search compares two vectors, and the one of the passage was made before anyone had asked. It says what the passage is about, not whether it answers this question. A second model can read the two side by side. It is called a *reranker*, or by its build a *cross-encoder*. [A paper from 2019](https://arxiv.org/abs/1901.04085) did this with a language model.",
        },
        { type: "example", question: "water", citation: 3, text: "From [the example on the home page](/#example). After the merge this passage stood {example/water/merged}, and three are sent. The second reader put it {example/water/reread}, so the answer could be written from it." },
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
          text: "It finds nothing new. On the papers a right passage was among the ten for {second-reading/papers_among_10_read:share} of the questions, and for the others no order could help. It also makes mistakes: there it brought a right passage into the first three for {second-reading/papers_brought_up_at_3_reading_10:count} questions, and pushed one out for {second-reading/papers_pushed_down_at_3_reading_10:count}.",
        },
        {
          type: "ways",
          ways: [
            { name: "A second reader", term: "cross-encoder", text: "A small model reads your question together with each of the best passages and sorts them again. It is too slow for every passage, so it only gets the best few.", costs: "In the experiment, {second-reading/reading_10_ms:ms} for ten passages, on top of a search of {second-reading/search_ms:ms}." },
            { name: "A smaller second reader", term: "TinyBERT cross-encoder", text: "Does the same with a much smaller model. How much it finds has not been measured here.", costs: "{reader/small:s} of processor time for ten passages, where the usual one takes about {reader/usual:s}, in a test on this site’s server in December 2026." },
          ],
        },
        { type: "note", title: "It has a limit too", text: "The reader here takes in {second-reading/tokens_read_by_the_reranker:count} tokens, the question among them. Of a longer passage it judges the beginning." },
        {
          type: "sum",
          costs: "Time for every question, and more with every passage it reads.",
          without: "If the right passage is not among those found, a better order does not help. Look at the search first. Leave it out as well where every moment counts.",
          here: either(
            "It is off unless the admin turns it on. This site has measured one such reader, in English.",
            "As the site does it, there is no second reading unless the admin turns it on. In Build, the stage [Second reading](build:second_reading) has “A second reader” and “A smaller second reader” for a pipeline of your own. The first of them is the one that this site has measured, in English.",
          ),
        },
      ],
    },
    {
      id: "chat-model",
      title: "A chat model as the reader: LLM reranking",
      blocks: [
        {
          type: "p",
          text: "The chat model can do the same work, without another model to install. There are two ways to ask it.",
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
          text: "A chat model can follow a wish that a small reader does not know, such as “the newest first”. But it answers in words, and words can be wrong in more ways than a score. A number may be missing from its list or stand there twice. Whoever builds this checks the list, and keeps the old order when it does not hold. And a list gives places alone: it does not say whether even the first passage is any good.",
        },
        {
          type: "sum",
          costs: "A call before the answer, and all passages paid for a second time.",
          without: "Take a small reader first. It is quicker, costs nothing by the call, and gives a score for each passage.",
          here: either(
            "No chat model sorts the passages, and how well one would has not been measured here.",
            "As the site does it, no chat model sorts the passages. In Build, “The chat model sorts them” is in the stage [Second reading](build:second_reading). How well it does so has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "variety",
      title: "Not the same thing twice: MMR",
      blocks: [
        {
          type: "p",
          text: "Often the best passage has a twin: another version of the file, or the paragraph that repeats it. Both fit the question equally well, so both stand at the top, and the second says nothing that the first did not. For a wide question that place is wasted.",
        },
        {
          type: "p",
          text: "*Maximal marginal relevance* (MMR), [a method from 1998](https://www.cs.cmu.edu/~jgc/publication/MMR_DiversityBased_Reranking_SIGIR_1998.pdf), takes the best passage first. Then, for every other one, it takes how well it fits and subtracts how much it is like those already taken. A weight says which of the two counts for more.",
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
          costs: "No model and hardly any time. A right passage that resembles another right one can fall out.",
          without: "Leave it out where one fact is asked for. There the second best passage is better than a different one.",
          here: either(
            "This site sends what the ranking has at the top, alike or not. What variety would bring has not been measured here.",
            "As the site does it, what the ranking has at the top is sent, alike or not. In Build, “Not the same thing twice” is in the stage [What is sent](build:sent), and you set how much the fit counts. What variety brings has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "order",
      title: "What stands first: the order in the prompt",
      blocks: [
        {
          type: "p",
          text: "A chat model does not read all of a prompt equally well. [A study from 2023](https://arxiv.org/abs/2307.03172) moved the passage with the answer through a long prompt. The models used it best when it stood at the beginning or at the end, and overlooked it more often in between. This is known as *lost in the middle*.",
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
          text: "As in the file has a use of its own. Three passages from one chapter are easier to follow in the order they were written in, and a step does not come before the one it rests on.",
        },
        { type: "note", title: "How long is long?", text: "Three passages of {second-reading/default_size:chars} are a short prompt, with hardly a middle to get lost in. The study was about long ones, and about the models of its year. Whether it holds for today’s is a question for a test." },
        {
          type: "sum",
          costs: "Nothing.",
          without: "With a handful of short passages, leave them in the order of the ranking.",
          here: either(
            "The best passage stands first. Other orders have not been measured here.",
            "As the site does it, the best passage stands first. In Build, the stage [What is sent](build:sent) has all three of these orders, under “In what order”. The other two have not been measured here.",
          ),
        },
      ],
    },
    {
      id: "shorter",
      title: "Shorter passages: context compression",
      blocks: [
        {
          type: "p",
          text: "Of a passage that holds the answer, one sentence may be needed. The rest is read and paid for, and can lead astray. So a passage can be shortened before it is sent, with the question in view.",
        },
        {
          type: "ways",
          ways: [
            { name: "Only the sentences that fit", term: "extractive compression", text: "Each sentence is held against the question, and the best are kept. What is sent stands in the file word for word, so it can be cited.", costs: "A second reading of every sentence." },
            { name: "A summary", term: "abstractive compression", text: "A model writes a short text from the passages. It can put together what stands in several, and it can get something wrong. A citation then leads to words that are in no file.", costs: "Another call, or a model trained for it." },
          ],
        },
        {
          type: "p",
          text: "[One paper](https://arxiv.org/abs/2310.04408) reports texts cut down to 6% of their length, and [another](https://arxiv.org/abs/2310.06839) shortens the prompt itself. What the figure does not show is which sentence was lost: “unless one side objects” is easily taken for something that can go.",
        },
        {
          type: "p",
          text: "There are two simpler ways to the same end. Smaller passages hold less that is not needed: see [Size and overlap](/learn/chunking#size). And the prompt can be filled up to a length (*context budget*) instead of a number of passages, so that long ones do not make it grow.",
        },
        {
          type: "sum",
          costs: "Time or a call before every answer, and now and then the half sentence that mattered.",
          without: "With three passages there is little to save. Think of it when you send twenty, or pay by the word.",
          here: either(
            "Passages are sent whole, and nothing of this has been measured.",
            "Passages are sent whole, in a pipeline from Build too. There, “An amount of text” in the stage [What is sent](build:sent) fills the prompt up to a length with whole passages. Nothing of this has been measured.",
          ),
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
            "Take questions that got a poor answer, and look where the right passage stood. If it was not found at all, go back to [the search](learn:step-meaning_search).",
            "If it was found and stood too far down, let a second reader have the best ten. In the experiment here that was worth between {second-reading/claims_recall_at_3_reading_10_vs_off_points:plain} and {second-reading/papers_recall_at_3_reading_10_vs_off_points:plain} points in the first three.",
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
      text: "In Ask, press “Show the steps” under an answer and open “Merge”. Put the first passages in an order of your own, by how well each answers the question, and compare. If the admin has turned on the second reading, its step shows which passages moved, and how far. Look for one that fell and should not have.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "In [Ask](/ask), press “Show the steps” under an answer and open “Merge”. Put the first passages in an order of your own, by how well each answers the question. Then choose “A second reader” in the stage “Second reading” of Build, type the same question and press “Compare”. You see which passages move, and how far. Look for one that fell and should not have.",
      href: stageHref("second_reading"),
      label: "Go to Build",
    },
  ),
  build: "Who reads the best passages again and how many, how many are sent or how much text, how much a passage has to differ from those before it, its neighbors, and the order in the prompt can be chosen there.",
  measured: {
    by: ["second-reading", "how-many-passages"],
    not: more(
      "A chat model as the reader, MMR, the order in the prompt and shortening have not been measured here. And no chat model took part in the experiments: a better order of passages is not yet a better answer.",
      NOT_YET,
    ),
  },
};
