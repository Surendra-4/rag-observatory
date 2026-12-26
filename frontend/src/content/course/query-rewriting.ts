import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "query-rewriting",
  line: "People ask in few words, in their own words, and with half of the matter left unsaid. This chapter shows what can be done to a question before it is searched for, and how that goes wrong.",
  head: {
    title: "Query rewriting for RAG: multi-query and HyDE",
    description: "What to do with a question before RAG searches for it: restating follow-ups, multi-query, HyDE, step-back questions, decomposition, routing, and the risks.",
  },
  about: "query-rewriting",
  sections: [
    {
      id: "follow-ups",
      title: "Follow-ups: restating a question",
      blocks: [
        {
          type: "p",
          text: "“And for pets?” is a clear question to whoever heard the one before it. A search did not hear it. It gets three words, and finds passages about pets in general.",
        },
        { type: "p", text: "So the question is written out in full first: “How much is the deposit for a flat with pets?” This is the one change to a question that every conversation needs. It is called *query rewriting*, and that name is used for most of what follows, too." },
        { type: "step", id: "restated" },
        { type: "note", title: "What the chat model gets", text: "The full wording is for the search. The chat model that writes the answer reads the conversation itself, with your question as you typed it." },
        {
          type: "sum",
          costs: "One short call to the chat model for every follow-up, before the search can begin.",
          without: "A search box without a conversation does not need it, and neither does the first question of one.",
          here: either(
            "It is always on for follow-ups. How often a restated question asks something else than was meant has not been measured here.",
            "As the site does it, this is always done for a follow-up. In Build, the stage [The question](build:question) lets a pipeline do without “Restate a follow-up”, or read fewer of the earlier questions for it. How often a restated question asks something else than was meant has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "clean-up",
      title: "Cleaning up: query normalization",
      blocks: [
        {
          type: "p",
          text: "“Hi, could you maybe look up what the PTO policy says for Dec?” holds three words that matter. The others are read by the search as well. Rules can put this right, without a model:",
        },
        {
          type: "ways",
          ways: [
            { name: "Clean it up", term: "query normalization", text: "Drops filler words and brings dates to one form. It works by rules, so nothing is guessed." },
            { name: "Your own abbreviations", term: "synonym list", text: "Writes abbreviations out in full, by a list that you keep. A question with “PTO” in it can then find “paid time off”.", costs: "Somebody has to keep the list." },
            { name: "Spelling", term: "spelling correction", text: "Repairs a word that was typed wrongly. Take care with names and part numbers: to a program they look like mistakes." },
          ],
        },
        {
          type: "p",
          text: "Word search gains the most from this, since it goes by the letters. Meaning search forgives a typing mistake more easily, but it does not know what an abbreviation means in your house.",
        },
        {
          type: "sum",
          costs: "No model and no time to speak of.",
          without: "Leave it out where people ask in whole sentences and use the words of the files.",
          here: either(
            "A question is searched for as it was typed. Word search skips very common words and cuts off endings in any case.",
            "As the site does it, a question is searched for as it was typed. In Build, the stage [The question](build:question) has “Clean it up” and “Your own abbreviations”, and nothing that corrects spelling. Word search skips very common words and cuts off endings in any case.",
          ),
        },
      ],
    },
    {
      id: "wordings",
      title: "Other wordings: multi-query",
      blocks: [
        {
          type: "p",
          text: "Your question is one of many ways to ask, and the file may use another. A chat model can write some of these other ways. All of them are searched for, and the lists are merged as [the two searches are](learn:step-merge). A passage that comes up for several wordings then stands high.",
        },
        { type: "step", id: "reworded" },
        {
          type: "p",
          text: "This helps when files use other words than people do. It can also stray: in [a paper on RAG-Fusion](https://arxiv.org/abs/2402.03367), as this way is called when places are merged, some answers went off the topic because a wording did.",
        },
        {
          type: "sum",
          costs: "One call to the chat model before the search, and a search for each wording.",
          without: "Leave it out for names, numbers and exact terms. There is only one way to write them.",
          here: either(
            "The admin can turn it on. It is off by default, with {site/wordings:count} wordings, and a search waits no longer than {site/wait_for_wordings:count} seconds for them. How much more it finds has not been measured here.",
            "As the site does it, this is off unless the admin turns it on. There are then {site/wordings:count} wordings by default, and a search waits no longer than {site/wait_for_wordings:count} seconds for them. In Build, “Other wordings” are in the stage [The question](build:question), and you choose how many. How much more they find has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "imagined",
      title: "An imagined answer: HyDE",
      blocks: [
        {
          type: "p",
          text: "A question and its answer do not look alike. One asks, the other states, and it is the answers that are in your files. So a chat model is asked to make an answer up, and the search looks for real passages like it. The name is short for [hypothetical document embeddings](https://arxiv.org/abs/2212.10496).",
        },
        {
          type: "p",
          text: "It does not matter that the made-up answer is wrong. “The deposit is two months’ rent” brings up the passage on deposits, and that one says what it really is. The made-up text is used for the search by meaning only, and is never shown as an answer.",
        },
        {
          type: "p",
          text: "It does matter if the model has no idea of the subject. Asked about something that only your files know, it writes about something else, and the search goes there.",
        },
        {
          type: "sum",
          costs: "One call to the chat model for each imagined answer.",
          without: "Leave it out where questions share their words with the files, and where the subject is known to nobody outside.",
          here: either(
            "The admin can turn it on, beside or in place of other wordings. It is off by default, and has not been measured here.",
            "As the site does it, this is off unless the admin turns it on, beside or in place of other wordings. In Build, “An imagined answer” is in the stage [The question](build:question). What it brings has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "wider",
      title: "Wider questions, smaller questions",
      blocks: [
        { type: "p", text: "Sometimes the question is fine, and still no single passage answers it. Then other questions have to be asked beside it." },
        {
          type: "ways",
          ways: [
            { name: "The wider question too", term: "step-back prompting", text: "Also searches for [the general matter behind your question](https://arxiv.org/abs/2310.06117). Useful when a detail only makes sense with its background.", costs: "One call, and one more search." },
            { name: "Split it", term: "query decomposition", text: "Turns “compare A and B” into a question for each, and searches for all of them. Useful when no single passage holds the answer. The parts can also be asked [one after another](https://arxiv.org/abs/2210.03350), each with the answer to the one before.", costs: "One call, and a search for each part." },
          ],
        },
        {
          type: "table",
          of: "words",
          title: "One question, and what each way would search for",
          head: ["Way", "What is searched for"],
          rows: [
            ["As it was asked", "Is the deposit in Leeds higher than in York?"],
            ["Other wordings", "Which city asks for more deposit, Leeds or York? · Deposit amounts for Leeds and York"],
            ["An imagined answer", "The deposit in Leeds is two months’ rent, and in York it is one."],
            ["The wider question too", "How are deposits set?"],
            ["Split it", "How much is the deposit in Leeds? · How much is the deposit in York?"],
          ],
          caption: "Made up for this page. No model wrote it.",
        },
        {
          type: "p",
          text: "One call can do several of these. The chat model is asked for the wordings, the wider question and the parts at once, and people wait for one answer instead of three.",
        },
        {
          type: "sum",
          costs: "A call before the search, more searches, and more passages that compete for the same few places in the prompt.",
          without: "If most questions ask for one fact, the parts of a question are the question itself.",
          here: either(
            "A question is searched for whole, and neither way has been measured here. You can do it by hand: ask for A, then for B, then for the difference.",
            "As the site does it, a question is searched for whole. In Build, the stage [The question](build:question) has both ways, “The wider question too” and “Split it”. Neither has been measured here. You can also do it by hand: ask for A, then for B, then for the difference.",
          ),
        },
      ],
    },
    {
      id: "routing",
      title: "Choosing the way: query routing",
      blocks: [
        {
          type: "p",
          text: "Not every message needs a search. “Thank you” does not, and neither does “make that shorter”. And of those that do, some belong to certain files, some need one search and some need several. To tell this from the question is called *routing*.",
        },
        {
          type: "ways",
          ways: [
            { name: "By rules", term: "query routing", text: "Tells from the wording of the question whether to search at all, and in which files. You can read the rules, and they always decide the same." },
            { name: "By the chat model", term: "LLM routing", text: "The chat model says whether the question needs a search. It copes with wordings that nobody thought of.", costs: "One call for every message." },
            { name: "By a small model", term: "a trained classifier", text: "A model that learned to [tell simple questions from hard ones](https://arxiv.org/abs/2403.14403) sends each on its way: no search, one search or several.", costs: "Examples to train it with." },
          ],
        },
        {
          type: "p",
          text: "The system can also ask back. “Which contract do you mean?” is one more message for the person, and often better than a good answer about the wrong contract.",
        },
        {
          type: "sum",
          costs: "A wrong turn. If the search is skipped for a question that needed it, the answer comes from what the model remembers.",
          without: "If in doubt, search. One search too many costs little.",
          here: either(
            "Every question is searched for. You choose the files yourself, with “Look in”.",
            "As the site does it, every question is searched for, and you choose the files yourself, with “Look in”. In Build, the stage [The question](build:question) has the first two of these ways, “By rules” and “By the chat model”. How often they take a wrong turn has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "wrong",
      title: "What can go wrong: drift, time, cost",
      blocks: [
        {
          type: "ways",
          ways: [
            { name: "Straying from the question", term: "query drift", text: "A wording means something slightly else, and the search finds good passages for it. The answer reads well and answers another question." },
            { name: "Waiting", term: "latency", text: "The chat model has to finish before the search can begin. That is added to every question, also to those that were fine as they were." },
            { name: "Paying", term: "cost", text: "Each call is paid for, or counts against the limit of a free plan. With one call before the search and one for the answer, the same limit serves half as many questions." },
          ],
        },
        { type: "p", text: "So go about it in this order:" },
        {
          type: "list",
          numbered: true,
          items: [
            "Restate follow-ups. Without that, a conversation does not work.",
            "Collect questions that failed, and look at why. If the passage was found but stood too far down, another wording is not what is missing.",
            "Try rules before a model.",
            "Turn on one way at a time, and ask all of your [test questions](/learn/retrieval-metrics#test-set) again, also those that worked before.",
            "Always search for the question as it was asked, too. Then a bad wording can add passages, but not take the place of the question.",
            "Show what was searched for. Whoever asked sees at once when it is not what they meant.",
          ],
        },
      ],
    },
  ],
  leavesOut: [
    "How the lists that come back are merged: [Both, merged](learn:step-merge).",
    "How the passages that were found are sorted once more: [Second reading](learn:step-second_reading).",
    "Searching again after reading what was found: [Several steps and agents](/learn/advanced-rag#steps).",
  ],
  tryIt: either(
    {
      text: "Do it by hand. In Ask, choose “Passages only”, ask the same thing in two ways, and compare which passages come up. Then ask a question and a short follow-up, such as “And how much is it?”, press “Show the steps”, and see which words were added.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "In the stage “The question” of Build, turn on “Other wordings”, type a question about your files and press “Compare”. Which passages come up only with them, and do they belong to the question? You are told beforehand how many calls to the chat model that takes. A follow-up needs a question before it, so try that in [Ask](/ask): ask a question, then something short such as “And how much is it?”, press “Show the steps”, and see which words were added.",
      href: stageHref("question"),
      label: "Go to Build",
    },
  ),
  build: "Restating follow-ups, cleaning up, your own abbreviations, other wordings, imagined answers, the wider question, splitting and routing can each be turned on there, and most of them tried on a question before you save.",
  measured: {
    by: [],
    not: more(
      "None of the ways in this chapter has been measured here. Whether they help depends on your files and on how people ask. What is said of them comes from the papers it links to and from what this site does.",
      NOT_YET,
    ),
  },
};
