import type { WrittenChapter } from "@/lib/learn/course";
import { NOTHING_EVALUATED, either, more, partHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "retrieval-metrics",
  term: "retrieval metrics",
  line: "Does the search find the right passages, and does it put them first? With some questions whose answers you know, both can be counted. This chapter shows how, and what each number leaves out.",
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
          text: "Somebody asks five questions, likes the answers and says that it works. The sixth question comes from somebody else and goes wrong. To know more than that you need questions whose answers you have looked up yourself, and which you can ask again after every change. Such a list is called a *test set* or a *golden set*.",
        },
        { type: "p", text: "Beside each question stands what is needed to judge the search, and later the answer:" },
        {
          type: "ways",
          ways: [
            { name: "The words that answer it", term: "marks, relevance judgments", text: "The file, and the words in it that hold the answer. A passage is right if it holds all of them, at that place. One question can have several such places, each with a degree: three if it answers the question, two if it helps, one if it only touches it." },
            { name: "The right answer", term: "reference answer", text: "One or two sentences of yours. The search can be measured without them. [The answer](/learn/rag-evaluation) cannot, or only in part." },
            { name: "A note that there is none", term: "unanswerable question", text: "Put in some questions that your files do not answer. Only those show whether the system says so." },
          ],
        },
        {
          type: "p",
          text: "Mark the words, and not the number of a passage. “The seventh passage is right” means nothing any more once the files are cut in another way, and comparing two ways to cut is one of the things you want a test set for.",
        },
        {
          type: "p",
          text: "Take the questions from people who will really ask, in their own words. And take several kinds, because a system can be good at one kind and fail at another: one fact, several facts from several places, a comparison, something that has changed over time, something about all of the files together.",
        },
        {
          type: "note",
          title: "Who wrote the questions",
          text: "In the findings here, the questions about Wikipedia were written by people who had the paragraph in front of them, and share its words. Word search alone then had a right passage in the first three for {rank-fusion/wikipedia_recall_at_3_words:share}. For questions about papers, from people who had seen only the title and the abstract, it was {rank-fusion/papers_recall_at_3_words:share}. The files differ too, so not all of that gap is the wording.",
        },
        {
          type: "p",
          text: more(
            "A table with four columns will do: question, right answer, file, quoted words. Tools have forms of their own. [RAGAS](https://docs.ragas.io/en/stable/references/evaluation_schema/), a library for measuring, keeps one line of JSON for each question. [BEIR](https://github.com/beir-cellar/beir/wiki/Load-your-custom-dataset), a collection of public test sets, takes three files: the texts, the questions, and a table of which text is right for which question.",
            "[Evaluate](evaluate:test-questions) reads a table with these four columns, and a test set of RAGAS too.",
          ),
        },
        {
          type: "sum",
          costs: "Somebody’s time. For every question, the answer has to be looked up in the files and marked.",
          without: "As long as you alone use it and read the passages each time, you see for yourself what goes wrong.",
          here: more(
            "The findings about finding the right passage use public test sets: up to {rank-fusion/wikipedia_questions:count} questions about Wikipedia articles, {rank-fusion/papers_questions:count} about research papers and {rank-fusion/claims_questions:count} claims about abstracts. They say nothing about your files.",
            "For those, you keep test questions of your own in Evaluate, under [Your test questions](evaluate:test-questions).",
          ),
        },
      ],
    },
    {
      id: "found",
      title: "Found or not: hit rate, recall, precision",
      blocks: [
        {
          type: "p",
          text: "All the numbers in this chapter can be worked out on one question. Three places in the files are right for it. The search has brought back five passages. Two of them hold one of these places each, and the third place was not found.",
        },
        { type: "figure", of: "found", caption: "Made up: one question, the five passages that the search put first, and a place that it missed. Marked in color is what somebody marked as right." },
        {
          type: "p",
          text: "How many passages count is for you to say. That number is called *K*, as in *recall@K*. Take the number that you send to the chat model. Here it is five.",
        },
        {
          type: "ways",
          ways: [
            { name: "Found at all", term: "hit rate", text: "Whether at least one right passage is among the first K. Over all questions it is the share for which something right was found. In the example something was. It does not say how much: one mark of five counts as much as all five." },
            { name: "How much was found", term: "recall@K", text: "The marks that the first K passages hold, as a share of all marks of the question. Here two of three, {worked/recall:share}. It counts when an answer needs several facts. Large passages hold more marks by their size alone." },
            { name: "Found within a prompt", term: "recall at a character budget", text: "As “How much was found”, but passages are taken in their order until {worked/prompt_chars:chars} are full, and the last one is cut off there. So small and large passages get the same room. If each passage here has {worked/passage_chars:count}, the first three fit, with one mark of three: {worked/within_a_prompt:share}." },
            { name: "How much of it is right", term: "precision@K", text: "The right ones among the first K passages, divided by K. Here two of five, {worked/precision:share}. If fewer came back, the missing places count as wrong. If one passage holds everything that is right, only one of the five can be right, and {worked/highest_precision:share} is all there is to reach." },
            { name: "Both in one", term: "F1@K", text: "“How much was found” and “How much of it is right” in one number: twice their product, divided by their sum. Here {worked/f1:plain}. It is high only if both are, and it does not say which of the two is low." },
            { name: "How much of the prompt is needed", term: "token precision", text: "The marked characters that were sent to the chat model, as a share of all that were sent. If {worked/marked_sent_chars:count} of {worked/sent_chars:chars} are marked, that is {worked/prompt_precision:share}." },
            { name: "How far prompt and marks overlap", term: "intersection over union (IoU)", text: "The marked characters that were sent, divided by all that were sent or marked. It falls when much else is sent, and also when marked words are missing. Here {worked/prompt_iou:share}, since {worked/marked_chars:count} are marked in all." },
          ],
        },
        {
          type: "p",
          text: "The last two are always low, because most of a passage is what stands around the answer. That is no fault. In [a test by Chroma](https://www.trychroma.com/research/evaluating-chunking), which counts them in tokens, the best way to cut a text reached 8% in both. They are for holding two settings against each other, not against 100%.",
        },
        {
          type: "note",
          title: "Not the recall of an index",
          text: "In the chapter on [vector indexes](learn:indexes), recall is the share of the *nearest* vectors that an index found. Here it is the share of the *right* places. An index can find every nearest vector, and the answer is in none of those passages.",
        },
        { type: "p", text: "Which of these you go by can turn a result round. These are the same searches, over the same papers, counted in two ways:" },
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
          costs: "Only the searches. No chat model takes part, so you can count again after every change.",
          without: "If each of your questions has one right place, “Found at all” and “How much was found” are the same number. Then one of them will do.",
          here: more(
            "The findings count for how many questions a right passage was among the first so many, which is “Found at all”, and the same within a prompt of a set length. The other metrics of this section are not used in them.",
            "In Evaluate, all seven stand under [What to measure](evaluate:measure), in the groups “To start with” and “More on the search”. Each has an example worked out there, and can be measured on your own questions.",
          ),
        },
      ],
    },
    {
      id: "places",
      title: "At which place: MRR, MAP, NDCG",
      blocks: [
        {
          type: "p",
          text: "The metrics so far do not care about the order. It matters all the same: a right passage at the fourth place is lost when three are sent. Three metrics look at the places.",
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
          title: "The same name, another sum",
          text: "For NDCG some tools take two to the power of the degree, less one, in place of the degree. The same order then has {worked/ndcg_by_powers:plain}, where it is {worked/ndcg:plain} here. With places that are only right or wrong, [both ways agree](https://en.wikipedia.org/wiki/Discounted_cumulative_gain).",
        },
        {
          type: "p",
          text: "An average hides much. An MRR of one half can mean that the right passage is always second. It can also mean that it is first for half of the questions, and nowhere for the other half. Those are two different faults, so look at the places themselves too.",
        },
        {
          type: "p",
          text: "A [second reading](learn:step-second_reading) shows what such a number is good for: it puts the same ten passages into another order. On research papers, a right passage was among the ten for {second-reading/papers_recall_at_10_off:share} of the questions, before and after. That metric cannot see any difference. The MRR did: it rose from {second-reading/papers_mrr_off:plain} to {second-reading/papers_mrr_reading_10:plain}, and on Wikipedia articles from {second-reading/wikipedia_mrr_off:plain} to {second-reading/wikipedia_mrr_reading_10:plain}. [The experiment](/findings/second-reading) has the rest.",
        },
        {
          type: "sum",
          costs: "For NDCG, a degree for every mark. The other two need only right or wrong.",
          without: "If one passage is enough to answer each of your questions, take the MRR and leave the other two.",
          here: more(
            "The findings give the MRR. MAP and NDCG are not used in them. A full server compares its own vector indexes by an MRR and an NDCG too, but those hold an index against the exact scan, and not against right places.",
            "In Evaluate, all three can be measured for a pipeline: [Place of the first right one](measure:mrr), [Places of all right ones](measure:map) and [Order, by how much each helps](measure:ndcg).",
          ),
        },
      ],
    },
    {
      id: "difference",
      title: "Is the difference real? Confidence intervals",
      blocks: [
        {
          type: "p",
          text: "One setting finds something right for sixteen of twenty questions, and another for seventeen. Is the second better, or was it lucky with one question? You can work out how far chance alone could move the difference:",
        },
        {
          type: "list",
          numbered: true,
          items: [
            "Ask both settings the same questions, and take the difference for each question by itself.",
            "From these questions, draw as many again at random. Some come up twice and some not at all. Take the average difference.",
            "Do that ten thousand times, and leave out the lowest and the highest fortieth part of the results. What is left is the *confidence interval*.",
            "If zero lies inside it, there is no clear difference.",
          ],
        },
        {
          type: "p",
          text: "Two results from [one experiment here](/findings/second-reading) show both cases. On {second-reading/papers_questions:count} questions about papers, a second reading put a right passage into the first three {second-reading/papers_recall_at_3_reading_10_vs_off_points:plain} points more often, with an interval from {second-reading/papers_recall_at_3_reading_10_vs_off_low:plain} to {second-reading/papers_recall_at_3_reading_10_vs_off_high:plain}. That is a gain. For the first place alone it was {second-reading/papers_recall_at_1_reading_10_vs_off_points:plain} points, from {second-reading/papers_recall_at_1_reading_10_vs_off_low:plain} to {second-reading/papers_recall_at_1_reading_10_vs_off_high:plain}. That may be nothing.",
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
          title: "The best of many",
          text: "Try twenty settings, and one of them comes out on top by luck alone. Keep some questions aside while you try, and ask them once, at the very end.",
        },
        {
          type: "sum",
          costs: "A short sum, and the same questions asked of both settings.",
          without: "Where one setting wins on nearly every question, you see it without the sum.",
          here: more(
            "In the four findings about finding the right passage, every comparison has such an interval, from ten thousand draws. There, whole files are drawn again with all of their questions, since questions about one file are alike.",
            "In Evaluate, [Compare two](evaluate:compare) works out the interval for every metric that two runs have in common, from as many draws of the questions.",
          ),
        },
      ],
    },
    {
      id: "synthetic",
      title: "Questions made by a model: synthetic test sets",
      blocks: [
        {
          type: "p",
          text: "Writing fifty questions takes patience, so people often ask a chat model for them. It is shown a passage, and writes a question that this passage answers, with the right answer. The passage is then the mark. [RAGAS](https://docs.ragas.io/en/stable/concepts/test_data_generation/rag/), [DeepEval](https://deepeval.com/docs/golden-synthesizer) and [LlamaIndex](https://developers.llamaindex.ai/python/examples/evaluation/retrieval/retriever_eval/) can all do this.",
        },
        {
          type: "p",
          text: "Such questions have two faults. They borrow the words of the passage, which makes the search look better than it is, and word search most of all. And some of them cannot be answered, or only by somebody who has the passage in front of them: “What does the second paragraph say?”",
        },
        {
          type: "list",
          items: [
            "Read each one, and throw out what nobody would ask.",
            "Reword those that repeat the passage.",
            "Add questions that need two passages, and questions that your files do not answer. A model that is shown a single passage writes neither.",
            "Put real questions in their place as people ask them.",
          ],
        },
        {
          type: "sum",
          costs: "A call to a chat model for a few questions at a time, and your time to read them. The passages go to the provider of that model.",
          without: "If people have already asked questions, take those.",
          here: more(
            "This site has not made any test questions with a model. Whether such questions pick the same winner as questions from people has not been measured here.",
            "Evaluate writes none for you either. Under [Your test questions](evaluate:test-questions) you mark the answer in a file, take questions you have asked, or import a table.",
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
            "Write down twenty questions, a few of which your files do not answer. Mark the words that answer the others.",
            "Look at “Found at all” first, for the number of passages you send. Where nothing right was found, the fault lies before the chat model, and a better chat model does not repair it.",
            "Then ask for many more passages than you send. If the right one turns up further down, its place is the problem: [send more](learn:step-sent_on), or have the best [read a second time](learn:step-second_reading). If it does not turn up at all, look at [how the file was read](learn:step-read) and at [the cut](learn:step-cut).",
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
      text: "Make five test questions about a file of yours in Evaluate: open the file, mark the words that answer a question, and write the question to them. Then measure them. “Found at all” and “Place of the first right one” are ticked already, and neither asks the chat model anything. Look at a question for which nothing right was found. Was the passage cut badly, or did the question use other words than the file?",
      href: partHref("test-questions"),
      label: "Go to Evaluate",
    },
  ),
  evaluate: "You write questions about your own files there and mark the words that answer them. Every metric of this chapter can then be measured for a pipeline, and is worked out on a question of yours. Two pipelines can be compared, with the interval for each difference.",
  measured: {
    by: ["second-reading", "chunk-size"],
    not: more(
      "The findings use “Found at all”, the same within a prompt, and the MRR. The other metrics are explained here on a made-up example and have not been used on this site’s search. How many questions a test needs, and what questions written by a model are worth, has not been measured here either.",
      NOTHING_EVALUATED,
    ),
  },
};
