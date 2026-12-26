import type { WrittenChapter } from "@/lib/learn/course";
import { STATEMENTS } from "@/lib/learn/measuring";
import { NOTHING_EVALUATED, either, more, partHref } from "@/lib/learn/rooms";

const PLACES = ["first", "second", "third", "fourth", "fifth"];

export const chapter: WrittenChapter = {
  slug: "rag-evaluation",
  term: "RAG evaluation",
  line: "An answer can read well and be wrong, or be right and say more than its source does. This chapter shows what can be judged in an answer, how a second model is used as the judge, and how far to trust it.",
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
          text: "Every metric of an answer holds two or three pieces against each other: the question, the passages that were sent, the answer that was written, and the right answer, if somebody has written one down. Which pieces a metric looks at tells you what it can see, and what it cannot.",
        },
        {
          type: "ways",
          ways: [
            { name: "The answer against its passages", text: "Does it say only what it was given to read? This needs no right answer, so it can be asked of every answer there is." },
            { name: "The answer against the question", text: "Is it an answer to what was asked?" },
            { name: "The passages against the right answer", text: "Was everything there to write a good answer from?" },
            { name: "The answer against the right answer", text: "Is it right?" },
          ],
        },
        {
          type: "p",
          text: "Little of this can be told by comparing letters. “Two months’ rent” and “twice the monthly rent” say the same in other words. So a chat model is asked to judge. It splits a text into *statements*, also called claims: short sentences that each say one thing. Then it says for each whether something supports it. The rest is counting.",
        },
        {
          type: "table",
          of: "words",
          title: "One answer and the right one, statement by statement",
          head: ["Statement", "In the answer", "In the right answer", "A passage that says it"],
          rows: STATEMENTS.map(({ text, given, right, passage }) => [text, given ? "yes" : "no", right ? "yes" : "no", passage ? `the ${PLACES[passage - 1]}` : "none"]),
          caption: "Made up, like the question and the five passages, which are in [the chapter before this one](/learn/retrieval-metrics#found).",
        },
        { type: "p", text: "What this chapter counts “in the table” is counted in this one." },
        {
          type: "sum",
          costs: "A right answer for every test question, for half of the metrics. And a judge.",
          without: "Read twenty answers yourself first. That tells you which of these metrics you need.",
          here: more(
            "The answers in Ask are not judged. You can press a number in one and read the passage behind it.",
            "In Evaluate, the answers to your test questions can be judged, for a pipeline or as the site does it. Every metric of this chapter stands there under [What to measure](evaluate:measure), in the groups “The answer” and “The answer, judged”.",
          ),
        },
      ],
    },
    {
      id: "faithful",
      title: "Kept to the passages: faithfulness",
      blocks: [
        {
          type: "p",
          text: "RAG is there so that a model answers from what it was given, and does not [make something up](learn:hallucination). Whether it did is therefore the first thing to measure.",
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
          text: "The first says nothing about truth. An answer that follows a wrong file keeps to its passages in full. An answer that states nothing, because it only says that it does not know, has no value at all: write down *none*, not zero.",
        },
        {
          type: "p",
          text: "The two divide the wrong statements between them. One that no passage supports came from the chat model itself, and counts in the first. One that a passage does support was picked up from there, and counts in the second. The remedy differs as well: stricter instructions for the one, a better search or better files for the other.",
        },
        {
          type: "sum",
          costs: "One or two calls to the judge for each answer. The second metric needs a right answer too.",
          without: "If you judge one thing only, judge the first of these. It needs no right answer.",
          here: more(
            "The instructions ask the chat model to use only the passages. How well it keeps to that has not been measured here.",
            "In Evaluate, [Kept to the passages](measure:faithfulness) and [Misled by passages](measure:noise) count it for your own questions.",
          ),
        },
      ],
    },
    {
      id: "asked",
      title: "Answers what was asked: answer relevancy",
      blocks: [
        { type: "p", text: "Everything in an answer can be true and well supported, and still not be what somebody wanted to know. One way to notice is to go backward: from a good answer, the question can be guessed." },
        {
          type: "ways",
          ways: [
            { name: "Answers what was asked", term: "answer relevancy", text: "The judge writes three questions that the answer would fit, and this is how alike their [vectors](learn:vector) are to the one of your question. If they are {worked/alike_first:plain}, {worked/alike_second:plain} and {worked/alike_third:plain} alike, it is their average, {worked/answer_relevancy:plain}. An evasive answer has zero." },
          ],
        },
        {
          type: "p",
          text: "It does not say whether the answer is right. And a correct “that is not in your files” has zero too, so read it beside the share of [answers that decline](/learn/rag-evaluation#citations). How high it gets depends on the model that makes the vectors. Compare only numbers from the same one.",
        },
        {
          type: "sum",
          costs: "The judge writes three questions for each answer, and each of them needs a vector.",
          without: "If you have right answers, hold the answer against those. One that misses the question does not agree with them either.",
          here: more(
            "It has not been measured on this site’s answers.",
            "In Evaluate, [Answers what was asked](measure:answer_relevancy) is one of the judged metrics.",
          ),
        },
      ],
    },
    {
      id: "passages",
      title: "The passages, judged: context precision and recall",
      blocks: [
        {
          type: "p",
          text: "The chapter before this one counted marked words. If nobody has marked any, a judge can say whether the passages were of use. It goes by the right answer instead.",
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
          text: "Read the first two together. If one useful passage stands first, the second metric is perfect, whatever useless ones follow and whatever is missing. Only the first tells you that something is missing.",
        },
        {
          type: "note",
          title: "It is not precision@K",
          text: "In spite of its name, context precision is an average over places. It is a relative of [MAP](/learn/retrieval-metrics#places), which also counts what was not found. So the same five passages have {worked/context_precision:plain} here and {worked/map:plain} there.",
        },
        {
          type: "p",
          text: "A right answer that is not covered means that the search missed something. The chat model cannot make up for that, and should not try.",
        },
        {
          type: "sum",
          costs: "A call to the judge for all passages together, or one for each passage, depending on the tool.",
          without: "If the right words are marked in your files, count those instead. That takes no judge, and a sum does not err.",
          here: more(
            "The findings go by marked words, so these three are not used in them.",
            "Evaluate has all three, beside those that go by marked words: [The right answer is covered](measure:context_recall), [Useful passages first](measure:context_precision) and [Names are covered](measure:names_covered).",
          ),
        },
      ],
    },
    {
      id: "correct",
      title: "Correct: answer correctness and similarity",
      blocks: [
        { type: "p", text: "Is the answer right? To say so, somebody has to know the right one. There are four ways to hold the two against each other, one with a judge and three without." },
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
          text: "The last two are for short facts: a name, a date, a number. [SQuAD](https://rajpurkar.github.io/SQuAD-explorer/), a public test with questions about Wikipedia articles, goes by them. BLEU and ROUGE, which [RAGAS offers as well](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/), also compare the words of two texts. For answers in whole sentences, statements tell you more.",
        },
        {
          type: "p",
          text: "An answer that is longer than yours loses in all but the second of these, even if all it adds is true. So look at the statements that made the difference before you call an answer wrong.",
        },
        {
          type: "note",
          title: "The same name, another sum",
          text: "What is described here first, RAGAS calls [factual correctness](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/factual_correctness/). Its [answer correctness](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/answer_correctness/) mixes in the similarity of the vectors for a quarter.",
        },
        {
          type: "sum",
          costs: "A right answer for every question, from somebody who knows. The judge is a call for each.",
          without: "Leave it out where many answers are right, as for “summarize this”.",
          here: more(
            "The correctness of answers has not been measured on this site.",
            "Evaluate has all four for a question that you have written a right answer to. The first of them, [Agrees with the right answer](measure:answer_correctness), needs the judge.",
          ),
        },
      ],
    },
    {
      id: "citations",
      title: "Citations and refusals",
      blocks: [
        {
          type: "p",
          text: "A number behind a statement promises that the passage says so. The first two metrics test that promise. They come from [a paper on answers with citations](https://arxiv.org/abs/2305.14627).",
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
          text: "Neither means anything alone. A system that always declines is perfect in the first, and stricter instructions tend to raise both. Whether an answer declines is told by its words, by rules for one language, such as English. Those rules can be wrong.",
        },
        {
          type: "p",
          text: "Look at the passages, too. If the right one was not found, then declining is what the chat model should do, and the fault is the search’s. [One study](https://arxiv.org/abs/2411.06037) found that larger models often answer wrongly instead of declining when the passages are not enough.",
        },
        {
          type: "sum",
          costs: "A judge for the first two. For the last two, test questions that your files do not answer.",
          without: "Where an answer shows no sources, there is nothing to test in them. Refusals are worth counting everywhere.",
          here: more(
            "The chat model is asked to give a passage number after each statement, and to say when the answer is not there. How often it does either has not been measured here.",
            "In Evaluate, all five of these can be measured. [Names a source](measure:citations_present) and the two on declining are told without a judge.",
          ),
        },
      ],
    },
    {
      id: "judge",
      title: "Can a judge be trusted? LLM as a judge",
      blocks: [
        {
          type: "p",
          text: "The judge is a chat model, with the faults of one. [A study from 2023](https://arxiv.org/abs/2306.05685) found that such a judge agreed with people more than 80% of the time. It also found that a judge favors the answer it is shown first, and the longer one. A few habits help:",
        },
        {
          type: "list",
          items: [
            "Ask for the verdict on each statement, not for a grade. A verdict can be looked up in the passage, and a grade cannot.",
            "Do not change the judge. Another model or other instructions make another scale. Note the model, the instructions and the day beside every number.",
            "Let another model judge than the one that wrote, if you have two.",
            "Remember that the judge reads your files. A sentence in them can be meant for it: see [Text that gives orders](/learn/production-rag#orders).",
            "Judge some answers yourself, and compare. [RAGAS’s guide](https://docs.ragas.io/en/stable/howtos/applications/align-llm-as-judge/) advises 100 to 200 of them.",
          ],
        },
        {
          type: "p",
          text: "When you compare, do not go by the agreement alone. Say that of a hundred answers the judge passes {worked/judge_passes:count} and you pass {worked/person_passes:count}, and that you agree on {worked/both_agree:count}. That sounds like a lot. But two people who only guessed, with the same generosity, would agree on about {worked/agree_by_chance:count}. *Cohen’s kappa* counts how much of the way from there to full agreement you have come: {worked/kappa:plain}. Zero is no better than chance, and one is full agreement.",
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
          costs: "By [its source code](https://github.com/explodinggradients/ragas), RAGAS makes 14 calls for one answer over five passages, for five metrics: faithfulness, answer relevancy, context precision, context recall and answer correctness. Asked for in a fixed form, all of it can come from one call.",
          without: "Marked words, exact matches, times and costs can be counted. Do not have a model judge what can be counted.",
          here: either(
            "No judge reads the answers in Ask. How well one would agree with people has not been measured here.",
            "No judge reads the answers in Ask. In Evaluate, the judge is the chat model that also writes the answers. It judges an answer for all nine judged metrics in one call. They use the formulas of RAGAS but not its instructions, so they are no RAGAS scores. How well this judge agrees with people has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "tools",
      title: "RAGAS, DeepEval, TruLens, LangSmith: same names, other sums",
      blocks: [
        { type: "p", text: "You need not write a judge yourself. There are tools for it, and they use much the same words. What they count behind those words is not always the same." },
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
          text: "The first column shows how much that matters. Take the answer from the table above. No passage says that the deposit earns interest, and none denies it. RAGAS counts three of four statements. DeepEval counts four of four, since nothing contradicts any. So never hold a number from one tool against a number from another, and say which tool a number is from.",
        },
        {
          type: "p",
          text: "RAGAS also has three quick judgments, which it lists as [Nvidia metrics](https://docs.ragas.io/en/stable/concepts/metrics/available_metrics/nvidia_metrics/): answer accuracy, context relevance and response groundedness. A judge gives one of three grades, twice, with two differently worded instructions, and the average is taken. That is cheap and rough, and comes without reasons. [ARES](https://arxiv.org/abs/2311.09476) goes another way. It trains small judges, and corrects them with a few hundred labels from people. [Haystack](https://docs.haystack.deepset.ai/docs/evaluation) has evaluators of its own and can call RAGAS and DeepEval.",
        },
        {
          type: "note",
          title: "What counts as good",
          text: "None of these sources names a value above which a system is good. [DeepEval](https://deepeval.com/docs/metrics-introduction) lets a metric pass at 0.5 unless told otherwise. That is a setting and not a finding. Compare your system with itself, before and after a change.",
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
        { type: "p", text: "A test set holds the questions that you thought of. Once others use the system, they ask the rest. There is no right answer beside those, but there are signs." },
        {
          type: "ways",
          ways: [
            { name: "A thumb, up or down", term: "explicit feedback", text: "One press under the answer, with a line on what was wrong. Only some people press it, and not by chance. So read what they write, and do not lean on the share." },
            { name: "What people do next", term: "implicit feedback", text: "They ask the same thing again in other words, or they open the source and leave. Both are hints and no proof." },
            { name: "Two rankings in one list", term: "interleaving", text: "The passages of two searches are mixed, and you count whose passages get opened. Nobody has to be asked." },
            { name: "The same test, again and again", term: "regression testing", text: "The test set is run after every change and on a fixed day. What has become worse shows before somebody complains." },
          ],
        },
        {
          type: "p",
          text: "The best use of a bad answer is to make a test question of it: the words that were typed, the right answer, and the place in the files that should have been found. The next change then has to get it right.",
        },
        {
          type: "p",
          text: "Questions are private, and an answer can quote a private file. Settle what you keep before you begin, and tell people: see [Hiding, recording, forgetting](/learn/production-rag#forgetting).",
        },
        {
          type: "sum",
          costs: "Something new to store about people, and somebody who reads it.",
          without: "With a handful of users, ask them.",
          here: more(
            "There is no thumb under an answer. The site counts which of its features are used, unless you turn that off, and never what was asked or answered.",
            "In Evaluate, you can ask the same test questions again after a change, and hold the two runs against each other under [Compare two](evaluate:compare). No run starts by itself.",
          ),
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
  evaluate: "Every metric from “Kept to the passages” to “Declines when it should not” can be measured there, for the answers of a pipeline of yours. The judged ones come from one call for each question. They use the formulas of RAGAS but not its instructions, so they are no RAGAS scores. Before a run starts, you are told how many calls it takes.",
  measured: {
    by: [],
    not: more(
      "Nothing in this chapter has been measured here: not the answers of this site, and not how well a judge agrees with people. The definitions and the facts about other tools are from the pages it links to, and the numbers without a source are made up, to show how the sums go.",
      NOTHING_EVALUATED,
    ),
  },
};
