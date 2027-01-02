import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, partHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "retrieval-metrics",
  term: "retrieval metrics",
  line: "Does your search find the right passages and put them first? You can count both.",
  able: "write test questions for your files, and tell a real gain from luck.",
  head: {
    title: "Evaluating RAG retrieval: recall@K, MRR, NDCG",
    description: "How to measure the search of a RAG system: a test set of your own, hit rate, recall@K, precision@K, MRR, MAP and NDCG on one example, and what chance does.",
  },
  about: "retrieval-metrics",
  sections: [
    {
      id: "test-set",
      title: "A test set of your own: the golden set",
      blocks: [
        {
          type: "p",
          text: "A few good answers do not show that it works. You need questions whose answers you looked up yourself, to ask again after every change. That list is called a *test set* or *golden set*.",
        },
        { type: "p", text: "For each question, write down:" },
        {
          type: "ways",
          ways: [
            { name: "The words that answer it", term: "marks, relevance judgments", text: "The file, and the words in it that hold the answer. A passage is right if it holds all of them, at that place. One question can have several such places, each with a degree: three if it answers the question, two if it helps, one if it only touches it." },
            { name: "The right answer", term: "reference answer", text: "One or two sentences of yours. The search can be measured without them. [The answer](/learn/rag-evaluation) cannot, or only in part." },
            { name: "A note that there is none", term: "unanswerable question", text: "Include a few your files cannot answer, so you can check the system says so." },
          ],
        },
        {
          type: "p",
          text: "Mark the words, not the passage number. Once the files are cut differently, “the seventh passage” means nothing, and comparing cuts is one reason to have a test set.",
        },
        {
          type: "p",
          text: "Take questions from the people who will really ask, and of several kinds, such as one fact, facts from several places, a comparison, a change over time or all the files at once. A system can handle one kind and fail another.",
        },
        {
          type: "note",
          title: "Who wrote the questions",
          text: "In the findings here, Wikipedia questions came from people looking at the paragraph, and word search alone had a right passage in the first three for {rank-fusion/wikipedia_recall_at_3_words:share}. For paper questions, written from title and abstract, it was {rank-fusion/papers_recall_at_3_words:share}. The files differ too, so wording is only part of the gap.",
        },
        {
          type: "p",
          text: more(
            "A table with four columns does it, for question, answer, file and quoted words. Tools have their own formats. [RAGAS](https://docs.ragas.io/en/stable/references/evaluation_schema/) keeps a line of JSON per question, and [BEIR](https://github.com/beir-cellar/beir/wiki/Load-your-custom-dataset) uses three files, for the texts, the questions and which text answers which.",
            "[Evaluate](evaluate:test-questions) reads a table with these four columns, and a test set of RAGAS too.",
          ),
        },
        {
          type: "sum",
          costs: "A test set costs somebody’s time, since every answer has to be looked up in the files and marked.",
          without: "You can do without one while you alone use it and read the passages each time.",
          here: either("The findings here use public test sets, with up to {rank-fusion/wikipedia_questions:count} questions about Wikipedia, {rank-fusion/papers_questions:count} about research papers and {rank-fusion/claims_questions:count} claims about abstracts. They say nothing about your files.", "The findings here use public test sets, with up to {rank-fusion/wikipedia_questions:count} questions about Wikipedia, {rank-fusion/papers_questions:count} about research papers and {rank-fusion/claims_questions:count} claims about abstracts. They say nothing about your files. For those, you keep test questions of your own in Evaluate, under [Your test questions](evaluate:test-questions)."),
        },
      ],
    },
    {
      id: "found",
      title: "Found or not: hit rate, recall, precision",
      blocks: [
        {
          type: "p",
          text: "Take one question with three right places in the files. The search brought back five passages. Two of them hold one place each, and the third was missed.",
        },
        { type: "figure", of: "found", caption: "Made up: one question, the five passages that the search put first, and a place that it missed. Marked in colour is what somebody marked as right." },
        {
          type: "p",
          text: "*K* is how many passages count, as in *recall@K*. Use the number you send to the model, here five.",
        },
        {
          type: "ways",
          ways: [
            { name: "Found at all", term: "hit rate", text: "Whether any right passage is among the first K. Over all questions, the share with a hit. Finding one of three counts the same as finding all." },
            { name: "How much was found", term: "recall@K", text: "The share of the right places found, here two of three ({worked/recall:share}). It matters when an answer needs several facts. Bigger passages hold more of them just by their size." },
            { name: "Found within a prompt", term: "recall at a character budget", text: "Like recall, but passages are counted until {worked/prompt_chars:chars} are full, so small and large passages get the same room. At {worked/passage_chars:count} characters each, three fit and hold one of the three marks, giving {worked/within_a_prompt:share}." },
            { name: "How much of it is right", term: "precision@K", text: "The right passages among the first K, divided by K, here two of five ({worked/precision:share}). Missing results count as wrong, and if one passage holds everything right, {worked/highest_precision:share} is the most you can get." },
            { name: "Both in one", term: "F1@K", text: "“How much was found” and “How much of it is right” in one number: twice their product, divided by their sum. Here {worked/f1:plain}. It is high only if both are, and it does not say which of the two is low." },
            { name: "How much of the prompt is needed", term: "token precision", text: "The marked characters that were sent to the chat model, as a share of all that were sent. If {worked/marked_sent_chars:count} of {worked/sent_chars:chars} are marked, that is {worked/prompt_precision:share}." },
            { name: "How far prompt and marks overlap", term: "intersection over union (IoU)", text: "The marked characters that were sent, divided by all that were sent or marked. It falls when much else is sent, and also when marked words are missing. Here {worked/prompt_iou:share}, since {worked/marked_chars:count} are marked in all." },
          ],
        },
        {
          type: "p",
          text: "The last two are always low, because most of a passage is context. In [a test by Chroma](https://www.trychroma.com/research/evaluating-chunking), counted in tokens, even the best cutting reached only 8% in both. Use them to compare settings, not against 100%.",
        },
        {
          type: "note",
          title: "Not the recall of an index",
          text: "This is not [index recall](learn:indexes), which counts the nearest vectors an index found. Here recall counts the right passages.",
        },
        { type: "p", text: "Which metric you use can flip the result. Here are the same searches on the same papers, counted two ways:" },
        {
          type: "table",
          title: "How often a right passage was found in research papers",
          head: ["Passage size", "In the first five passages", "In a prompt of 1,500 characters"],
          rows: [
            ["500 characters", "{chunk-size/papers_recall_at_5_merged_size_500:share}", "{chunk-size/papers_in_1500_chars_merged_size_500:share}"],
            ["1,000 characters", "{chunk-size/papers_recall_at_5_merged_size_1000:share}", "{chunk-size/papers_in_1500_chars_merged_size_1000:share}"],
            ["2,000 characters", "{chunk-size/papers_recall_at_5_merged_size_2000:share}", "{chunk-size/papers_in_1500_chars_merged_size_2000:share}"],
            ["3,000 characters", "{chunk-size/papers_recall_at_5_merged_size_3000:share}", "{chunk-size/papers_in_1500_chars_merged_size_3000:share}"],
          ],
          caption: "From the finding *What chunk size should you choose?*, with {chunk-size/papers_questions:count} questions. By the number of passages the largest win. By the length of the prompt the smallest do.",
        },
        {
          type: "sum",
          costs: "Counting these costs only the searches. No chat model takes part, so you can count again after every change.",
          without: "If each of your questions has one right place, “Found at all” and “How much was found” are the same number, and one of them will do.",
          here: either("The findings count for how many questions a right passage was among the first so many, which is “Found at all”, and the same within a prompt of a set length.", "The findings count for how many questions a right passage was among the first so many, which is “Found at all”, and the same within a prompt of a set length. In Evaluate, all seven stand under [What to measure](evaluate:measure), in the groups “To start with” and “More on the search”. Each has an example worked out there, and can be measured on your own questions."),
        },
      ],
    },
    {
      id: "places",
      title: "At which place: MRR, MAP, NDCG",
      blocks: [
        {
          type: "p",
          text: "So far order has not counted, but a right passage in fourth place is lost if you send three. These three metrics look at position:",
        },
        {
          type: "ways",
          ways: [
            { name: "Place of the first right one", term: "mean reciprocal rank (MRR)", text: "One divided by the place of the first right passage: one for the first place, a half for the second, and nothing if none is among the first K. The average over the questions is the MRR. Here the second passage is the first right one, which gives {worked/mrr:plain}. It says nothing about the right passages after that." },
            { name: "Places of all right ones", term: "mean average precision (MAP)", text: "For each mark that was found, the share of right passages from the top down to its place. These are added up and divided by the number of all marks. Here that is one of two at the second place and two of four at the fourth. Half and half, divided by three marks, is {worked/map:plain}. Marks that are missing lower it, and so do marks far down." },
            { name: "Order, by how much each helps", term: "NDCG@K", text: "Each mark gives its degree to the first passage that holds it, and less the further down that stands: {worked/weight_second:plain} of it at the second place, {worked/weight_fourth:plain} at the fourth. The sum is divided by that of the best order there could be. Here it is {worked/ndcg:plain}. It rests on the degrees, which are your own judgment." },
          ],
        },
        {
          type: "note",
          title: "NDCG is worked out two ways",
          text: "For NDCG some tools take two to the power of the degree, less one, in place of the degree. The same order then has {worked/ndcg_by_powers:plain}, where it is {worked/ndcg:plain} here. With places that are only right or wrong, [both ways agree](https://en.wikipedia.org/wiki/Discounted_cumulative_gain).",
        },
        {
          type: "p",
          text: "An average hides a lot. An MRR of one half can mean the right passage is always second, or that it is first half the time and missing the other half. Those are different faults, so look at the places too.",
        },
        {
          type: "p",
          text: "A [second reading](learn:step-second_reading) shows what MRR is for, since it only reorders the same ten passages. On research papers a right passage was among the ten for {second-reading/papers_recall_at_10_off:share} of questions both before and after, so that number cannot move. MRR did, from {second-reading/papers_mrr_off:plain} to {second-reading/papers_mrr_reading_10:plain}, and on Wikipedia from {second-reading/wikipedia_mrr_off:plain} to {second-reading/wikipedia_mrr_reading_10:plain}. [The experiment](/findings/second-reading) has the rest.",
        },
        {
          type: "sum",
          costs: "NDCG needs a degree for every mark. The other two need only right or wrong.",
          without: "If one passage is enough to answer each of your questions, take the MRR and leave the other two.",
          here: either("A full server also shows MRR and NDCG when it compares its vector indexes, measured against exact search.", "A full server also shows MRR and NDCG when it compares its vector indexes, measured against exact search. In Evaluate, all three can be measured for a pipeline: [Place of the first right one](measure:mrr), [Places of all right ones](measure:map) and [Order, by how much each helps](measure:ndcg)."),
        },
      ],
    },
    {
      id: "difference",
      title: "Is the difference real? Confidence intervals",
      blocks: [
        {
          type: "p",
          text: "Say one setting gets sixteen of twenty questions right and another seventeen. Is that better, or luck? You can estimate how far chance could move it:",
        },
        {
          type: "list",
          numbered: true,
          items: [
            "Ask both settings the same questions, and take the difference for each question by itself.",
            "Draw the same number of questions at random, repeats allowed, and average the difference.",
            "Do that ten thousand times and drop the lowest and highest fortieth of the results. What is left is the *confidence interval*.",
            "If zero lies inside it, there is no clear difference.",
          ],
        },
        {
          type: "p",
          text: "[One experiment here](/findings/second-reading) shows both cases, on {second-reading/papers_questions:count} questions about papers. A second reading put a right passage into the first three {second-reading/papers_recall_at_3_reading_10_vs_off_points:plain} points more often, with an interval from {second-reading/papers_recall_at_3_reading_10_vs_off_low:plain} to {second-reading/papers_recall_at_3_reading_10_vs_off_high:plain}, so it is a real gain. For first place alone it was {second-reading/papers_recall_at_1_reading_10_vs_off_points:plain} points, from {second-reading/papers_recall_at_1_reading_10_vs_off_low:plain} to {second-reading/papers_recall_at_1_reading_10_vs_off_high:plain}, which may be nothing.",
        },
        { type: "p", text: "More questions make the interval narrower, but slowly. Four times as many halve it:" },
        {
          type: "table",
          of: "sums",
          title: "How far chance can move a share of 80%",
          head: ["Questions", "Give or take, in points"],
          rows: [
            ["20", "{worked/give_or_take_20:plain}"],
            ["50", "{worked/give_or_take_50:plain}"],
            ["100", "{worked/give_or_take_100:plain}"],
            ["400", "{worked/give_or_take_400:plain}"],
          ],
          caption: "Worked out and not measured, for one share by itself: 1.96 times the root of 0.8 × 0.2 divided by the number of questions.",
        },
        {
          type: "p",
          text: "So with twenty questions you see large differences only. If two settings come out close, take the one that is cheaper or quicker, or ask more questions.",
        },
        {
          type: "note",
          title: "Trying many settings",
          text: "Try twenty settings, and one of them comes out on top by luck alone. Keep some questions aside while you try, and ask them once, at the very end.",
        },
        {
          type: "sum",
          without: "If one setting wins on nearly every question, you can tell without the sum.",
          here: either("In the four findings about finding the right passage, every comparison has such an interval, from ten thousand draws. There, whole files are drawn again with all of their questions, since questions about one file are alike.", "In the four findings about finding the right passage, every comparison has such an interval, from ten thousand draws. There, whole files are drawn again with all of their questions, since questions about one file are alike. In Evaluate, [Compare two](evaluate:compare) works this out for your runs."),
        },
      ],
    },
    {
      id: "synthetic",
      title: "Questions made by a model: synthetic test sets",
      blocks: [
        {
          type: "p",
          text: "Writing fifty questions is tedious, so people often get a chat model to do it. It reads a passage and writes a question the passage answers, plus the answer, and the passage becomes the mark. [RAGAS](https://docs.ragas.io/en/stable/concepts/test_data_generation/rag/), [DeepEval](https://deepeval.com/docs/golden-synthesizer) and [LlamaIndex](https://developers.llamaindex.ai/python/examples/evaluation/retrieval/retriever_eval/) can all do this.",
        },
        {
          type: "p",
          text: "Such questions reuse the passage’s words, which makes search look better than it is, word search most of all. Some only make sense with the passage in front of you, like “What does the second paragraph say?”",
        },
        {
          type: "list",
          items: [
            "Read each one, and throw out what nobody would ask.",
            "Reword those that repeat the passage.",
            "Add questions that need two passages, and questions that your files do not answer. A model that is shown a single passage writes neither.",
            "Swap in real questions as they arrive.",
          ],
        },
        {
          type: "sum",
          costs: "Writing them costs a call to a chat model for every few questions, and your time to read them. The passages go to that model’s provider.",
          without: "If people have already asked questions, use those instead.",
          here: either("This site has not made any test questions with a model.", "This site has not made any test questions with a model, and Evaluate writes none for you. Under [Your test questions](evaluate:test-questions) you mark the answer in a file, take questions you have asked, or import a table."),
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
            "Write down twenty questions, a few of which your files do not answer. Mark the words that answer the others.",
            "Check “Found at all” first, at the number of passages you send. If nothing right is found, a better chat model will not help.",
            "Then ask for many more passages than you send. If the right one shows up lower, [send more](learn:step-sent_on) or [rerank](learn:step-second_reading). If it does not show up at all, check [how the file was read](learn:step-read) and [the cut](learn:step-cut).",
            "Compare ways to cut by “Found within a prompt”. Counted by passages, the larger ones win by their size.",
            "Change one thing at a time. Write down what came out, with the day and the number of questions.",
          ],
        },
      ],
    },
  ],
  leavesOut: [
    "Whether the answer that was written is any good: [Measuring the answer](/learn/rag-evaluation).",
    "How many of the nearest vectors an index finds: [The kinds of index](learn:indexes).",
    "How long a search takes: [Time](/learn/production-rag#time).",
  ],
  tryIt: either(
    {
      text: "Do it by hand with five questions about a file of yours. Write down for each the words that answer it. In Ask, choose “Passages only”, ask them one after another, and note the place of the first passage that holds those words. For how many questions was it among the first three? Then divide one by each place and take the average: that is your MRR.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "In Evaluate, write five questions about one of your files and mark the words that answer each, then measure them. “Found at all” and “Place of the first right one” are already ticked and need no chat model. For each miss, was it the cut or the wording?",
      href: partHref("test-questions"),
      label: "Go to Evaluate",
    },
  ),
  evaluate: "You write questions about your own files there and mark the words that answer them. Every metric of this chapter can then be measured for a pipeline, and is worked out on a question of yours. Two pipelines can be compared, with the interval for each difference.",
  measured: {
    by: ["chunk-size", "second-reading"],
    not: "The findings use “Found at all”, also within a prompt, and MRR. The other metrics have not been measured here, nor has the number of questions a test needs, nor whether questions that a model wrote pick the same winner as questions from people.",
  },
};
