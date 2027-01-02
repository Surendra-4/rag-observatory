import type { WrittenChapter } from "@/lib/learn/course";
import { STATEMENTS } from "@/lib/learn/measuring";
import { either, more, partHref } from "@/lib/learn/rooms";

const PLACES = ["first", "second", "third", "fourth", "fifth"];

export const chapter: WrittenChapter = {
  slug: "rag-evaluation",
  term: "RAG evaluation",
  line: "An answer can read well and still be wrong. You can have a second model judge it.",
  able: "choose what to judge in your answers, and say how far to trust the judge.",
  head: {
    title: "RAG evaluation: metrics, RAGAS and LLM judges",
    description: "How to evaluate the answers of a RAG system: faithfulness, answer relevancy, context precision and recall, correctness, citations, and models as judges.",
  },
  about: "rag-evaluation",
  sections: [
    {
      id: "pieces",
      title: "Four pieces: question, passages, answer, right answer",
      blocks: [
        {
          type: "p",
          text: "Every answer metric compares two or three things out of the question, the passages, the answer and the right answer, if someone wrote one.",
        },
        {
          type: "ways",
          ways: [
            { name: "The answer against its passages", text: "Does it say only what it was given? This needs no right answer, so it works on any answer." },
            { name: "The answer against the question", text: "Is it an answer to what was asked?" },
            { name: "The passages against the right answer", text: "Was everything there to write a good answer from?" },
            { name: "The answer against the right answer", text: "Is it right?" },
          ],
        },
        {
          type: "p",
          text: "Comparing letters tells you little, since “two months’ rent” and “twice the monthly rent” mean the same, so a chat model judges. It splits the text into *statements* (or *claims*), each saying one thing, and says for each whether something supports it. The scores are counts of those.",
        },
        {
          type: "table",
          of: "words",
          title: "One answer and the right one, statement by statement",
          head: ["Statement", "In the answer", "In the right answer", "A passage that says it"],
          rows: STATEMENTS.map(({ text, given, right, passage }) => [text, given ? "yes" : "no", right ? "yes" : "no", passage ? `the ${PLACES[passage - 1]}` : "none"]),
          caption: "Made up, like the question and the five passages, which are in [the chapter before this one](/learn/retrieval-metrics#found).",
        },
        { type: "p", text: "Every “in the table” below means this one." },
        {
          type: "sum",
          costs: "Half of these need a right answer for every test question, and a judge to read them.",
          without: "Read twenty answers yourself first. That tells you which of these metrics you need.",
          here: either("Here the answers in Ask are not judged. You can press a number in one and read the passage behind it.", "The answers in Ask are not judged. You can press a number in one and read the passage behind it. In Evaluate, the answers to your test questions can be judged, for a pipeline or as the site does it. Every metric of this chapter stands there under [What to measure](evaluate:measure), in the groups “The answer” and “The answer, judged”."),
        },
      ],
    },
    {
      id: "faithful",
      title: "Kept to the passages: faithfulness",
      blocks: [
        {
          type: "p",
          text: "Measure this first. Did the model stick to the passages, or did it [make something up](learn:hallucination)?",
        },
        {
          type: "ways",
          ways: [
            { name: "Kept to the passages", term: "faithfulness, groundedness", text: "The judge splits the answer into statements. This is the share of them that the passages support. In the table it is three of four, {worked/faithfulness:share}: no passage says that the deposit earns interest." },
            { name: "Misled by passages", term: "noise sensitivity", text: "The statements that your right answer does not support but a passage does, as a share of all statements of the answer. Lower means that fewer were taken from a misleading passage. In the table there is none. Had the interest stood in a passage about some other flat, it would be one of four, {worked/noise_if_misled:share}." },
          ],
        },
        {
          type: "p",
          text: "Faithful does not mean true. A wrong file gives a faithful wrong answer. An answer that only says it does not know has nothing to score, so write down *none* rather than zero.",
        },
        {
          type: "p",
          text: "A wrong statement that no passage supports came from the model, so tighten the instructions. One that a passage supports was picked up from there, so fix the search or the files.",
        },
        {
          type: "sum",
          costs: "Each answer takes one or two calls to the judge. “Misled by passages” needs a right answer too.",
          without: "If you judge only one thing, judge whether the answer keeps to its passages. It needs no right answer.",
          here: either("The instructions ask the chat model to use only the passages.", "The instructions ask the chat model to use only the passages. In Evaluate, [Kept to the passages](measure:faithfulness) and [Misled by passages](measure:noise) count it for your own questions."),
        },
      ],
    },
    {
      id: "asked",
      title: "Answers what was asked: answer relevancy",
      blocks: [
        { type: "p", text: "An answer can be true and still miss the point. One way to check is to go backwards and guess the question from the answer." },
        {
          type: "ways",
          ways: [
            { name: "Answers what was asked", term: "answer relevancy", text: "The judge writes three questions that the answer would fit, and this is how alike their [vectors](learn:vector) are to the one of your question. If they are {worked/alike_first:plain}, {worked/alike_second:plain} and {worked/alike_third:plain} alike, it is their average, {worked/answer_relevancy:plain}. An evasive answer has zero." },
          ],
        },
        {
          type: "p",
          text: "It does not tell you the answer is right. A correct “not in your files” scores zero here too, so read it next to [the share of refusals](/learn/rag-evaluation#citations). Compare scores only from the same embedding model.",
        },
        {
          type: "sum",
          without: "If you have right answers, compare with those instead.",
          here: either("", "In Evaluate, [Answers what was asked](measure:answer_relevancy) is one of the judged metrics."),
        },
      ],
    },
    {
      id: "passages",
      title: "The passages, judged: context precision and recall",
      blocks: [
        {
          type: "p",
          text: "Without marked words, a judge can rate the passages against the right answer.",
        },
        {
          type: "ways",
          ways: [
            { name: "The right answer is covered", term: "context recall", text: "The judge splits your right answer into statements. This is the share of them that the passages support, whatever the chat model made of it. In the table it is four of five, {worked/context_recall:share}: that the keys come first was not found." },
            { name: "Useful passages first", term: "context precision", text: "The judge says of each passage that was sent whether it helps to answer. At the place of each useful one, the share of useful passages so far is taken, and these are averaged. With the second and the fourth of five useful, that is {worked/context_precision:plain}." },
            { name: "Names are covered", term: "context entity recall", text: "The names, places, dates and numbers of your right answer that also stand in the passages, as a share of all of them. They are compared letter by letter, so “J. Smith” does not match “John Smith”." },
          ],
        },
        {
          type: "p",
          text: "Read the first two together. Context precision is perfect as soon as one useful passage comes first, even with something missing, and only context recall shows the gap.",
        },
        {
          type: "note",
          title: "It is not precision@K",
          text: "In spite of its name, context precision is an average over places. It is a relative of [MAP](/learn/retrieval-metrics#places), which also counts what was not found. So the same five passages have {worked/context_precision:plain} here and {worked/map:plain} there.",
        },
        {
          type: "p",
          text: "Low recall means the search missed something, and no chat model can fix that.",
        },
        {
          type: "sum",
          costs: "The judge takes one call for all the passages, or one each, depending on the tool.",
          without: "If you have marked words, count those instead. That needs no judge.",
          here: either("The findings go by marked words, so these three are not used in them.", "The findings go by marked words, so these three are not used in them. Evaluate has all three, beside those that go by marked words: [The right answer is covered](measure:context_recall), [Useful passages first](measure:context_precision) and [Names are covered](measure:names_covered)."),
        },
      ],
    },
    {
      id: "correct",
      title: "Correct: answer correctness and similarity",
      blocks: [
        { type: "p", text: "To say an answer is right, you need the right one to hold it against. There are four ways, one with a judge and three without." },
        {
          type: "ways",
          ways: [
            { name: "Agrees with the right answer", term: "answer correctness", text: "The judge sorts the statements of both answers: in both, only in the given one, only in yours. Those in both are divided by themselves and half of all the others. In the table three are in both, one is only in the given answer and two are only in the right one: {worked/answer_correctness:plain}." },
            { name: "Says the same, in vectors", term: "semantic similarity", text: "How nearly the vectors of the answer and of your right answer point the same way: their cosine. It takes no chat model. But “is allowed” and “is not allowed” lie close together." },
            { name: "The same words", term: "exact match", text: "Whether the answer and your right answer are equal. Capital letters, punctuation, “a”, “an” and “the”, and the numbers of cited passages are not looked at. “Two weeks” and “within two weeks” are not equal." },
            { name: "Shared words", term: "word F1", text: "The words that stand in both answers, counted twice and divided by the words of the two together. “Two weeks” and “within two weeks” share two words, which gives {worked/word_f1:plain}. A “not” too many costs only one word." },
          ],
        },
        {
          type: "p",
          text: "The last two suit short facts like a name or a date, and [SQuAD](https://rajpurkar.github.io/SQuAD-explorer/), a public test on Wikipedia, scores with them. [RAGAS also has BLEU and ROUGE](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/). For answers in full sentences, statements tell you more.",
        },
        {
          type: "p",
          text: "A longer answer loses on all but similarity even when the extra is true, so check those claims before calling it wrong.",
        },
        {
          type: "note",
          title: "Two scores in RAGAS",
          text: "The first way here is what RAGAS calls [factual correctness](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/factual_correctness/). Its [answer correctness](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/answer_correctness/) also gives vector similarity a quarter of the score.",
        },
        {
          type: "sum",
          costs: "Every question needs a right answer from somebody who knows, and the judge takes a call for each.",
          without: "Skip it where many answers are right, as with “summarise this”.",
          here: either("", "In Evaluate, all four can be worked out for a question with a right answer of your own. The first, [Agrees with the right answer](measure:answer_correctness), needs the judge."),
        },
      ],
    },
    {
      id: "citations",
      title: "Citations and refusals",
      blocks: [
        {
          type: "p",
          text: "A number after a statement claims the passage supports it. The first two metrics check that claim. Both come from [a paper on answers with citations](https://arxiv.org/abs/2305.14627).",
        },
        {
          type: "ways",
          ways: [
            { name: "Backed by their sources", term: "citation recall", text: "The statements of the answer that are fully supported by the passages cited for them, as a share of all its statements." },
            { name: "Citations that are needed", term: "citation precision", text: "The citations that support their statement, alone or together with the others cited for it, as a share of all citations. One that adds nothing counts as wrong, and so do all citations of a statement that is not supported." },
            { name: "Names a source", term: "citations present", text: "Whether the answer cites at least one of the passages it was given. This can be told without a judge, and does not say whether the passage supports the answer. An answer that says the files do not have it needs no source, and is left out." },
          ],
        },
        {
          type: "p",
          text: "The paper has an example. Three statements cite two passages, one, and three. The second statement is not supported by its passage, and one of the three behind the third adds nothing. So two of three statements are backed, {worked/citation_recall:share}, and four of six citations are needed, {worked/citation_precision:share}.",
        },
        { type: "p", text: "Then there are the questions that your files do not answer. There the right thing to do is to say so." },
        {
          type: "ways",
          ways: [
            { name: "Declines when it should", term: "abstention", text: "Of the questions that you marked as having no answer in your files, the share where the answer says so. If it does for eight of ten, that is {worked/declined_rightly:share}." },
            { name: "Declines when it should not", term: "wrong abstention", text: "Of the questions that your files do answer, the share where the answer says they do not. If it does for four of forty, that is {worked/declined_wrongly:share}. Lower means that fewer were declined." },
          ],
        },
        {
          type: "p",
          text: "Neither means anything alone. A system that always declines scores perfectly on the first, and stricter instructions tend to raise both. Refusals are spotted by their wording, with English rules that can be wrong.",
        },
        {
          type: "p",
          text: "Check the passages too. If the right one was never found, refusing is correct and the search is at fault.",
        },
        {
          type: "sum",
          costs: "The first two need a judge. The last two need test questions that your files do not answer.",
          without: "Count refusals even where there are no sources.",
          here: either("", "In Evaluate, all five can be measured, and [Names a source](measure:citations_present) and the two on declining need no judge."),
        },
      ],
    },
    {
      id: "judge",
      title: "Can a judge be trusted? LLM as a judge",
      blocks: [
        {
          type: "p",
          text: "The judge is a chat model and has its faults. [A 2023 study](https://arxiv.org/abs/2306.05685) found it agreed with people more than 80% of the time, but favoured the answer shown first and the longer one. Some habits help:",
        },
        {
          type: "list",
          items: [
            "Ask for a verdict on each statement instead of a grade, since you can check a verdict against the passage.",
            "Keep the judge fixed, and note model, instructions and date next to every number.",
            "Let another model judge than the one that wrote, if you have two.",
            "Remember that the judge reads your files. A sentence in them can be meant for it: see [Text that gives orders](/learn/production-rag#orders).",
            "Judge some answers yourself, and compare. [RAGAS’s guide](https://docs.ragas.io/en/stable/howtos/applications/align-llm-as-judge/) advises 100 to 200 of them.",
          ],
        },
        {
          type: "p",
          text: "Agreement alone misleads. Say the judge passes {worked/judge_passes:count} of a hundred answers, you pass {worked/person_passes:count}, and you agree on {worked/both_agree:count}. Two people guessing at those rates would already agree on about {worked/agree_by_chance:count}. *Cohen’s kappa* says how much of the way from there to full agreement you got, here {worked/kappa:plain}. Zero is no better than chance and one is full agreement.",
        },
        {
          type: "ways",
          ways: [
            { name: "A chat model as judge", term: "LLM as a judge", text: "It can split an answer into statements, give reasons, and judge several things in one call.", costs: "Calls, and with them time, money, and your files at one more provider if it is not the one that answers." },
            { name: "A small model as judge", term: "natural language inference (NLI)", text: "A classifier that reads two texts and says whether one supports the other. [One of them](https://huggingface.co/cross-encoder/nli-deberta-v3-xsmall) takes 87 MB in rounded form. [HHEM](https://huggingface.co/vectara/hallucination_evaluation_model), from a company that sells such checks, is another.", costs: "It gives no reasons, and somebody else has to split the answer." },
          ],
        },
        {
          type: "sum",
          costs: "[RAGAS’s code](https://github.com/explodinggradients/ragas) makes 14 model calls for one answer over five passages and five metrics (faithfulness, answer relevancy, context precision and recall, answer correctness). With a fixed output form, one call can do it all.",
          without: "Do not have a model judge what can be counted, such as marked words, exact matches, times and costs.",
          here: either("No judge reads the answers in Ask.", "Ask does not judge its answers. In Evaluate, the model that writes the answers also judges them, all nine judged metrics in one call. It uses the RAGAS formulas with other instructions, so these are not RAGAS scores."),
        },
      ],
    },
    {
      id: "tools",
      title: "RAGAS, DeepEval, TruLens, LangSmith: same names, other sums",
      blocks: [
        { type: "p", text: "You need not write a judge yourself, since tools come with one. Their metric names match, but what they count does not always." },
        {
          type: "table",
          of: "words",
          title: "What each tool counts, by its own pages",
          head: ["Tool", "Kept to the passages", "Answers what was asked", "The passages", "Right or wrong"],
          rows: [
            ["[RAGAS](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/)", "*Faithfulness*: the share of statements that the passages support", "*Answer relevancy*: how alike questions written from the answer are to the real one", "*Context precision* and *context recall*, as in this chapter", "*Answer correctness* and *factual correctness*"],
            ["[DeepEval](https://deepeval.com/docs/metrics-introduction)", "*Faithfulness*: the share of statements that the passages do not contradict", "*Answer relevancy*: the share of the answer’s statements that fit the question", "*Contextual precision* and *contextual recall*, by the formulas of RAGAS. *Contextual relevancy*: the share of the passages’ statements that fit the question", "*G-Eval*, by criteria that you write"],
            ["[TruLens](https://www.trulens.org/getting_started/core_concepts/rag_triad/)", "*Groundedness*: whether the passages support it", "*Answer relevance*, by a judge", "*Context relevance*, by a judge", "Not said"],
            ["[LangSmith](https://docs.langchain.com/langsmith/evaluate-rag-tutorial)", "*Groundedness*: yes or no", "*Relevance*: yes or no", "*Retrieval relevance*: yes or no", "*Correctness*: yes or no"],
          ],
          caption: "Read on the pages linked in the table, on 25 December 2026. “Not said” means that this one page does not say it. The formulas can change with a new version.",
        },
        {
          type: "p",
          text: "Take the answer in the table above. No passage says the deposit earns interest, and none says it does not. RAGAS counts three of four statements as supported, DeepEval four of four because nothing contradicts them. So do not compare numbers across tools, and say which one a number came from.",
        },
        {
          type: "p",
          text: "There are also [RAGAS’s Nvidia metrics](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/nvidia_metrics/), cheap and rough, [ARES](https://arxiv.org/abs/2311.09476), which trains small judges, and [Haystack](https://docs.haystack.deepset.ai/docs/evaluation)’s own evaluators.",
        },
        {
          type: "note",
          title: "What counts as good",
          text: "None of these sources says what score is good. [DeepEval](https://deepeval.com/docs/metrics-introduction)’s pass mark of 0.5 is only a default. Compare your system with itself, before and after a change.",
        },
        {
          type: "note",
          title: "Older examples",
          text: "[RAGAS has changed](https://docs.ragas.io/en/stable/howtos/migrations/migrate_from_v03_to_v04/) how it is called. `evaluate()` and imports from `ragas.metrics` are on their way out, so code from an older guide may stop working.",
        },
      ],
    },
    {
      id: "after-launch",
      title: "After launch: online evaluation",
      blocks: [
        { type: "p", text: "A test set only has the questions you thought of, and real users ask the rest. Those have no right answer, but there are signs." },
        {
          type: "ways",
          ways: [
            { name: "A thumb, up or down", term: "explicit feedback", text: "A click under the answer, with a line on what was wrong. The people who click are not a random sample, so read what they write and do not trust the share." },
            { name: "What people do next", term: "implicit feedback", text: "They ask the same thing again in other words, or they open the source and leave. Both are hints and no proof." },
            { name: "Two rankings in one list", term: "interleaving", text: "The passages of two searches are mixed, and you count whose passages get opened. Nobody has to be asked." },
            { name: "The same test, again and again", term: "regression testing", text: "The test set is run after every change and on a fixed day. What has become worse shows before somebody complains." },
          ],
        },
        {
          type: "p",
          text: "The best use of a bad answer is a new test question, with the right answer and the passage that should have been found.",
        },
        {
          type: "p",
          text: "Questions are private, and an answer can quote a private file. Settle what you keep before you begin, and tell people: see [Hiding, recording, forgetting](/learn/production-rag#forgetting).",
        },
        {
          type: "sum",
          costs: "Feedback is data about people that you have to store, and somebody has to read it.",
          without: "With a handful of users, just ask them.",
          here: either("There is no thumb under an answer. The site counts which of its features are used, unless you turn that off, and never what was asked or answered.", "There is no thumb under an answer. The site counts which of its features are used, unless you turn that off, and never what was asked or answered. In Evaluate, you can ask the same test questions again after a change, and hold the two runs against each other under [Compare two](evaluate:compare). No run starts by itself."),
        },
      ],
    },
  ],
  leavesOut: [
    "Whether the right passages were found, by marked words and without a judge: [Measuring the search](/learn/retrieval-metrics).",
    "How the instructions get an answer to keep to its passages: [The prompt](learn:step-prompt).",
    "Systems that judge their own work before they answer: [Judging and correcting itself](/learn/advanced-rag#correcting).",
    "What an answer costs and how long it takes: [Running it for others](/learn/production-rag#time).",
  ],
  tryIt: either(
    {
      text: "Be the judge yourself. In Ask, ask something about a file you know well. Split the answer into statements, press the number behind each one, and see whether the passage says it. The share that is supported is the answer’s faithfulness. Then ask something that is not in your files, and see whether the answer says so.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "Be the judge yourself first. In [Ask](/ask), ask something about a file you know well. Split the answer into statements, press the number behind each one, and see whether the passage says it. The share that is supported is the answer’s faithfulness. Then make a test question of it in Evaluate, tick “Kept to the passages”, and have the answer judged. You are told how many calls to the chat model that takes before it begins. Where do you and the judge disagree?",
      href: partHref("measure"),
      label: "Go to Evaluate",
    },
  ),
  evaluate: "Every metric from “Kept to the passages” to “Declines when it should not” can be measured there, for the answers of a pipeline of yours. The judged ones come from one call for each question. They use the RAGAS formulas with other instructions, so these are not RAGAS scores. Before a run starts, you are told how many calls it takes.",
  measured: {
    by: [],
    not: "None of this has been measured here. Definitions and facts about other tools come from the linked pages, and numbers without a source are made up to show the sums.",
  },
};
