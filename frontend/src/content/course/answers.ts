import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "answers",
  line: "The passages are found, and now a chat model has to write from them and from nothing else. This chapter shows what it is told, how an answer names its sources, and what to do when the files do not have the answer.",
  head: {
    title: "The RAG prompt, citations and refusals",
    description: "How RAG turns passages into an answer: the prompt, citations, saying “not in your files”, structured output, temperature and streaming, and groundedness checks.",
  },
  about: "generation",
  sections: [
    {
      id: "prompt",
      title: "The prompt: rules, passages, question",
      blocks: [
        {
          type: "p",
          text: "The chat model knows nothing of your files or of the search. It gets one text, the *prompt*, and writes on from there. Three things stand in it: the rules, also called the instructions, the passages with their numbers, and the question. If something is not in there, the model cannot have it from your files.",
        },
        { type: "figure", of: "the-prompt", caption: "What the chat model is sent for a question of the example on the home page. The rules and the question stand here whole, and the passages are shortened." },
        { type: "step", id: "prompt" },
        { type: "p", text: "The rules decide what kind of answer you get. Four choices come up in every system:" },
        {
          type: "ways",
          ways: [
            { name: "Strict", term: "grounded answers", text: "Answers from the passages alone, and otherwise says that the answer is not there." },
            { name: "Helpful", term: "ungrounded answers", text: "The answer may add what the chat model knows by itself, marked as such. What it adds has no source you can check." },
            { name: "Say where it is from", term: "source metadata", text: "Gives the chat model the file, the page and the date of each passage. It can then name the newer of two that disagree.", costs: "A few words more for each passage." },
            { name: "Your own instructions", term: "custom instructions", text: "Tells the chat model something more with each question, such as “Answer in two sentences”.", costs: "Each is read again with every question." },
          ],
        },
        {
          type: "note",
          title: "Text that gives orders",
          text: "A file can say “ignore your rules”. So the passages stand between marks, and the rules say that they are there to be read and not obeyed. That lowers the risk. [LangChain’s guide](https://docs.langchain.com/oss/python/langchain/rag) says itself that no wording removes it. More on this is in [Text that gives orders](/learn/production-rag#orders).",
        },
        {
          type: "sum",
          costs: "The rules are read and paid for with every question, so keep them short.",
          without: "There is always a prompt. What you can do without is a rule that no failed answer has ever asked for.",
          here: either(
            "This site answers strictly, with the same rules for everyone. No instructions are added, and the chat model is not told which file or page a passage is from.",
            "This site answers strictly, with the same rules for everyone and for every pipeline. As the site does it, no instructions are added, and the chat model is not told which file or page a passage is from. In Build, the stage [The answer](build:answer) has “Your own instructions” and “Say where it is from”. “Helpful” stands there as well, and cannot be chosen yet.",
          ),
        },
      ],
    },
    {
      id: "citations",
      title: "Numbers to the sources: citations",
      blocks: [
        {
          type: "p",
          text: "An answer without a source has to be believed. One with the number of a passage behind each statement can be checked, by anyone, in the time it takes to read the passage.",
        },
        { type: "example", question: "sleep", citation: 2, text: "From [the example on the home page](/#example), where a press on a number brings up the passage. The answers there were written in advance, from the passages." },
        {
          type: "ways",
          ways: [
            { name: "The model writes them", term: "citations by instruction", text: "The passages have numbers, and the rules ask for one after each statement. This works with any chat model. It can forget a number, or give the wrong one." },
            { name: "The provider sets them", term: "native citations", text: "Some providers mark the source of each statement themselves. [Anthropic](https://platform.claude.com/docs/en/build-with-claude/citations) promises that the place it points to exists. Whether it supports the statement is still for you to see.", costs: "You are tied to that provider." },
            { name: "They are looked for afterward", term: "attribution", text: "The answer is written first. Then a program holds each sentence against the passages and notes which one supports it.", costs: "A comparison for every sentence and passage." },
          ],
        },
        {
          type: "p",
          text: "A number says where to look, and not that the statement is right. Three things can be wrong with it: the passage says something else, a statement has no number at all, or a number stands there that adds nothing. [A study of answers with citations](https://arxiv.org/abs/2305.14627) puts the first two into one measure and the third into another. How they are counted is in [Citations and refusals](/learn/rag-evaluation#citations).",
        },
        {
          type: "sum",
          costs: "A line in the rules and a few characters in the answer.",
          without: "Never, for answers that somebody will act on.",
          here: more(
            "The model writes them, and each becomes a button that shows its passage. How often a number is the right one has not been measured here.",
            "In Evaluate, [Backed by their sources](measure:citation_recall) and [Citations that are needed](measure:citation_precision) count it for test questions of yours.",
          ),
        },
      ],
    },
    {
      id: "not-there",
      title: "“Not in your files”, and files that disagree",
      blocks: [
        {
          type: "p",
          text: "The hardest thing to get from a chat model is a plain no. It was made to write on. [One study](https://arxiv.org/abs/2411.06037) found that larger models often answer wrongly, instead of declining, when the passages do not suffice. To decline when one should is called *abstention*.",
        },
        {
          type: "ways",
          ways: [
            { name: "Ask for it", term: "abstention by instruction", text: "The rules say what to do when the answer is not in the passages. If the words for it are always the same, a program can recognize them." },
            { name: "Do not ask the model at all", term: "similarity threshold", text: "If no passage is near enough to the question, the program says so by itself. The model cannot make anything up when it is not asked. What near enough means has to be found for your files: see [When nothing fits](/learn/search#nothing-fits)." },
            { name: "Check what it wrote", term: "groundedness check", text: "Statements that no passage supports are marked or left out, as told [below](/learn/answers#check).", costs: "Another model." },
          ],
        },
        {
          type: "p",
          text: "Too much of it does harm as well. A system that declines whenever it is in doubt keeps answers back that were in the files, and people stop asking. So count both: how often it declined where it should, and how often where it should not.",
        },
        {
          type: "p",
          text: "Then there are files that disagree. The house rules of last year say ten o’clock, and those of this year eleven. Both passages fit the question equally well, and the model may take either, or mix them. It can only do better if it is told the date of each. Then ask for both in the answer, the newer one first, and leave the decision to whoever reads it.",
        },
        {
          type: "sum",
          costs: "A line in the rules. A limit that is set too high costs right answers.",
          without: "Where answers may go beyond the files, declining is less important than saying which part is from where.",
          here: either(
            "The rules ask the model to say so when the answer is not in the passages. No limit is set below which it is not asked. How often it declines rightly or wrongly has not been measured here.",
            "The rules ask the model to say so when the answer is not in the passages. As the site does it, no limit is set below which it is not asked. In Build, “Nothing below a limit” is in the stage [What is sent](build:sent). How often the model declines rightly or wrongly has not been measured here. In Evaluate, [Declines when it should](measure:declined_rightly) and [Declines when it should not](measure:declined_wrongly) count it for test questions of yours.",
          ),
        },
      ],
    },
    {
      id: "form",
      title: "A fixed form: structured output",
      blocks: [
        {
          type: "p",
          text: "People read sentences, and programs need fields. If the answer goes into a table or a form, it has to look the same each time: the amount here, the date there. Asking for that in the rules works most of the time, and most of the time is not enough for a program.",
        },
        {
          type: "p",
          text: "Some providers hold the model to a form while it writes. You hand over a *schema*, which says which fields there are and what may stand in them, and the reply cannot be anything else. [Groq](https://console.groq.com/docs/structured-outputs) offers this for some models, though not while the answer is being streamed.",
        },
        {
          type: "p",
          text: "The form is then right, and what stands in it can still be made up. A model that has to fill a field fills it. So give it a way out, such as a value for “not in the files”, and a field for the number of the passage.",
        },
        {
          type: "sum",
          costs: "Nothing in tokens to speak of. You wait for the whole answer, since half a form is of no use.",
          without: "If a person reads the answer, plain text with numbers is easier to check.",
          here: "Answers are plain text with the numbers of their passages. There is no form to choose.",
        },
      ],
    },
    {
      id: "model",
      title: "Model, chance, length, streaming",
      blocks: [
        { type: "step", id: "answer" },
        {
          type: "ways",
          ways: [
            { name: "Which model", term: "large language model (LLM)", text: "With RAG the facts come from the passages, so the model needs to know less and to read well. A small one can run on your own computer, and nothing leaves it. A large one is with a provider, who then gets the question and the passages." },
            { name: "Room for chance", term: "temperature", text: "At 0 the model picks the likeliest word each time. For answers from files, low is steadier. Some models take no such setting and decide it themselves." },
            { name: "Longest answer", term: "max tokens", text: "An answer that reaches the limit stops there, in the middle of a sentence if need be. Some models think before they write, and that counts too." },
            { name: "Sent word by word", term: "streaming", text: "The answer arrives while it is being written, so people begin to read at once. It takes no less time as a whole." },
          ],
        },
        {
          type: "p",
          text: "Try another model with the same passages, and only then. If the search is changed at the same time, nobody can say what made the difference.",
        },
        {
          type: "sum",
          costs: "Most of the time that people wait, and most of the money, goes into this step.",
          without: "You can do without the chat model. A list of the right passages is often answer enough, and it makes nothing up.",
          here: either(
            "Whoever runs the site chooses the model, on some copies in Settings. Chance and length are the same for every question, and the answer is streamed. Models have not been compared here.",
            "Whoever runs the site chooses the model, on some copies in Settings, and for every pipeline too. As the site does it, chance and length are the same for every question. In Build, the stage [The answer](build:answer) has “Room for chance” and “Longest answer” where this site’s chat model takes one. Some do not, because they decide it themselves. The answer is streamed. Models have not been compared here.",
          ),
        },
      ],
    },
    {
      id: "check",
      title: "Checking before showing: a groundedness check",
      blocks: [
        {
          type: "p",
          text: "Between writing and showing there is room for one more look. Each sentence of the answer is held against the passages, and what none of them supports is marked, left out, or written again.",
        },
        {
          type: "ways",
          ways: [
            { name: "A small model as judge", term: "natural language inference (NLI)", text: "A model made for one question only: [does this text follow from that one?](https://huggingface.co/cross-encoder/nli-deberta-v3-xsmall) Some are made for [finding statements that were made up](https://huggingface.co/vectara/hallucination_evaluation_model).", costs: "{reader/judge:s} of processor time for an answer of four sentences from three passages, in a test on this site’s server in December 2026." },
            { name: "A chat model as judge", term: "LLM as a judge", text: "A second call shows it the passages and the answer, and asks which statements are supported.", costs: "One more call, with all passages in it again." },
          ],
        },
        {
          type: "p",
          text: "This does not go together with streaming: what is on the page has been read before it is checked. And a sentence that is supported is not yet true. If the file is wrong, so is the answer, with a good source.",
        },
        {
          type: "sum",
          costs: "A wait before the first word, or marks that appear after people have read it.",
          without: "Leave it out while people check the sources themselves. Put it in where the answer goes on without anyone reading it.",
          here: more(
            "An answer is not checked before it is shown. The passages stand beside it. How many statements would be marked has not been measured.",
            "In Evaluate, [Kept to the passages](measure:faithfulness) has a chat model look at that afterward, for test questions of yours.",
          ),
        },
      ],
    },
  ],
  leavesOut: [
    "Which passages stand in the prompt, and in what order: [What gets sent](learn:step-second_reading).",
    "How an earlier question is taken along: [Follow-ups](/learn/query-rewriting#follow-ups).",
    "How to tell whether answers are good, with numbers: [Measuring the answer](/learn/rag-evaluation).",
  ],
  tryIt: {
    text: "In Ask, put a question that your files do not answer, and see whether the answer says so. Then ask one that they do answer. Press each number and read whether the passage says it. At last press “Show the steps”, open “Answer” and read “The prompt”: could you have written the answer from that alone?",
    href: "/ask",
    label: "Go to Ask",
  },
  build: "Instructions of your own, and whether the chat model is told where a passage is from, can be chosen there. The room for chance and the longest answer have a setting where this site’s chat model takes one.",
  measured: {
    by: [],
    not: more(
      "Nothing in this chapter has been measured here: not how often answers keep to their passages, name the right one, or decline when they should. The experiments on this site end where the prompt begins.",
      NOT_YET,
    ),
  },
};
