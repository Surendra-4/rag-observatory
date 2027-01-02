import type { WrittenChapter } from "@/lib/learn/course";
import { either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "answers",
  line: "The model should answer from the passages and nothing else. That takes the right prompt, citations you can check and a way to say “not in your files”.",
  able: "read the prompt your question turns into, and check an answer against it.",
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
          text: "The model sees only the *prompt*, made of instructions, numbered passages and your question. Anything not in there cannot come from your files.",
        },
        { type: "figure", of: "the-prompt", caption: "The prompt for one question from the home page example, with the passages shortened." },
        { type: "step", id: "prompt" },
        { type: "p", text: "The instructions decide what kind of answer you get. Four common choices:" },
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
          text: "A file can say “ignore your rules”. The prompt fences the passages off, which lowers the risk, but [LangChain’s guide](https://docs.langchain.com/oss/python/langchain/rag) says no wording removes it. See [Text that gives orders](/learn/production-rag#orders).",
        },
        {
          type: "sum",
          costs: "The rules are read and paid for with every question, so keep them short.",
          without: "Drop any rule that no bad answer has called for.",
          here: either("This site answers strictly, with the same rules for everyone. The model is not told which file or page a passage is from.", "Here every pipeline gets the same rules, and the model is not told which file or page a passage is from. In Build, [The answer](build:answer) has “Your own instructions” and “Say where it is from”. “Helpful” is listed too, but you cannot pick it yet."),
        },
      ],
    },
    {
      id: "citations",
      title: "Numbers to the sources: citations",
      blocks: [
        {
          type: "p",
          text: "A number after each statement lets anyone check it against the passage.",
        },
        { type: "example", question: "sleep", citation: 2, text: "From [the example on the home page](/#example). Click a number there to see its passage. The answers were written in advance, from the passages." },
        {
          type: "ways",
          ways: [
            { name: "The model writes them", term: "citations by instruction", text: "The passages have numbers, and the rules ask for one after each statement. This works with any chat model. It can forget a number, or give the wrong one." },
            { name: "The provider sets them", term: "native citations", text: "Some APIs attach citations themselves. [Anthropic](https://platform.claude.com/docs/en/build-with-claude/citations) promises the cited place exists, not that it supports the claim.", costs: "You are tied to that provider." },
            { name: "They are looked for afterwards", term: "attribution", text: "The answer is written first. Then a program holds each sentence against the passages and notes which one supports it.", costs: "A comparison for every sentence and passage." },
          ],
        },
        {
          type: "p",
          text: "A number tells you where to look, but it can still be wrong. It may point to a passage that says something else, be missing, or add nothing. [A study of answers with citations](https://arxiv.org/abs/2305.14627) counts the first two in one score and the third in another. See [Citations and refusals](/learn/rag-evaluation#citations).",
        },
        {
          type: "sum",
          costs: "Citations cost a line in the prompt and a few characters per answer.",
          without: "Keep them if anyone acts on the answers.",
          here: either("Here the model writes them, and each becomes a button that shows its passage.", "Here the model writes them, and each becomes a button that shows its passage. In Evaluate, [Backed by their sources](measure:citation_recall) and [Citations that are needed](measure:citation_precision) count how often a number is right, on test questions of yours."),
        },
      ],
    },
    {
      id: "not-there",
      title: "“Not in your files”, and files that disagree",
      blocks: [
        {
          type: "p",
          text: "Getting a chat model to say no is hard, since it was made to keep writing. [One study](https://arxiv.org/abs/2411.06037) found that larger models often answer wrongly instead of declining when the passages are not enough. Declining when it should is called *abstention*.",
        },
        {
          type: "ways",
          ways: [
            { name: "Ask for it", term: "abstention by instruction", text: "The rules say what to do when the answer is not in the passages. If the words for it are always the same, a program can recognise them." },
            { name: "Do not ask the model at all", term: "similarity threshold", text: "If no passage is close enough, the program can say so itself without asking the model, so nothing gets made up. You have to find that cut-off on your own files. See [When nothing fits](/learn/search#nothing-fits)." },
            { name: "Check what it wrote", term: "groundedness check", text: "Statements that no passage supports are marked or left out, as told [below](/learn/answers#check).", costs: "Another model." },
          ],
        },
        {
          type: "p",
          text: "Refusing too much also hurts, because people stop asking. Count the right refusals and the wrong ones.",
        },
        {
          type: "p",
          text: "Files can disagree. Last year’s house rules say ten o’clock and this year’s say eleven, and the model may pick either or mix them. Give it each passage’s date, ask for both with the newer first, and let the reader decide.",
        },
        {
          type: "sum",
          costs: "Refusing costs a line in the rules, and a limit set too high costs right answers.",
          without: "If answers may go beyond your files, saying which part came from where matters more than refusing.",
          here: either("The rules ask the model to say so when the answer is not in the passages. No limit is set below which it is not asked.", "The instructions ask the model to say when the answer is not in the passages, and no similarity limit is set. In Evaluate, [Declines when it should](measure:declined_rightly) and [Declines when it should not](measure:declined_wrongly) count both on your test questions."),
        },
      ],
    },
    {
      id: "form",
      title: "A fixed form: structured output",
      blocks: [
        {
          type: "p",
          text: "If a program reads the answer, it needs the same fields every time. Asking for that in the prompt mostly works, but mostly is not enough for a program.",
        },
        {
          type: "p",
          text: "Some providers hold the model to a form while it writes. You hand over a *schema*, which says which fields there are and what may stand in them, and the reply cannot be anything else. [Groq](https://console.groq.com/docs/structured-outputs) offers this for some models, though not while the answer is being streamed.",
        },
        {
          type: "p",
          text: "The shape will be right, but the content can still be invented, because a model fills whatever field it is given. Give it a “not in the files” value and a field for the passage number.",
        },
        {
          type: "sum",
          costs: "A form costs hardly any extra tokens, but you wait for the whole answer.",
          without: "If a person reads the answer, plain text with numbers is easier to check.",
          here: "Here answers are plain text with the numbers of their passages. There is no form to choose.",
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
            { name: "Which model", term: "large language model (LLM)", text: "With RAG the facts come from the passages, so reading them well matters more than knowing a lot. A small model can run on your own computer, and nothing leaves it. A hosted one gets your question and passages." },
            { name: "Room for chance", term: "temperature", text: "At 0 the model picks the likeliest word each time, and low is steadier for answers from files. Some models do not let you set it." },
            { name: "Longest answer", term: "max tokens", text: "An answer that reaches the limit stops there, in the middle of a sentence if need be. Some models think before they write, and that counts too." },
            { name: "Sent word by word", term: "streaming", text: "The answer arrives while it is being written, so people begin to read at once. It takes no less time as a whole." },
          ],
        },
        {
          type: "p",
          text: "Compare models on the same passages. If you change the search too, you cannot tell which mattered.",
        },
        {
          type: "sum",
          costs: "Most of the time that people wait, and most of the money, goes into this step.",
          without: "You can do without the chat model. A list of the right passages is often enough of an answer, and it makes nothing up.",
          here: either("Whoever runs the site chooses the model, on some copies in Settings. Chance and length are the same for every question, and the answer is streamed.", "Whoever runs the site chooses the model, on some copies in Settings, and for every pipeline too. In Build, [The answer](build:answer) has “Room for chance” and “Longest answer”, where this site’s chat model takes one, and the answer is streamed."),
        },
      ],
    },
    {
      id: "check",
      title: "Checking before showing: a groundedness check",
      blocks: [
        {
          type: "p",
          text: "You can check an answer before showing it. Compare each sentence with the passages, then mark, drop or rewrite whatever none of them supports.",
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
          text: "This does not work with streaming, because people read the answer before it is checked. A supported sentence can still be false, as a wrong file gives a wrong answer with a good source.",
        },
        {
          type: "sum",
          costs: "A check costs a wait before the first word, or marks that appear after people have read the answer.",
          without: "Leave it out while people check the sources themselves. Put it in where the answer goes on without anyone reading it.",
          here: either("Here an answer is not checked before it is shown, and the passages stand beside it.", "Here an answer is not checked before it is shown, and the passages stand beside it. In Evaluate, [Kept to the passages](measure:faithfulness) has a chat model check your test answers afterwards."),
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
    text: "In Ask, put a question that your files do not answer, and see whether the answer says so. Then ask one that they do answer. Press each number and read whether the passage says it. Last, press “How this answer was made”, open “Answer” and read “The prompt”: could you have written the answer from that alone?",
    href: "/ask",
    label: "Go to Ask",
  },
  build: "Instructions of your own, and whether the chat model is told where a passage is from, can be chosen there. The room for chance and the longest answer have a setting where this site’s chat model takes one.",
  measured: {
    by: [],
    not: "How often answers stick to their passages, cite the right one or decline has not been measured here, and chat models have not been compared. The experiments stop at the prompt.",
  },
};
