import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "query-rewriting",
  line: "People ask short, vague questions. You can rewrite them before searching, and sometimes the rewrite makes things worse.",
  able: "decide which rewrites to turn on, and spot one that changed the question.",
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
          text: "“And for pets?” makes sense if you heard the question before it. The search did not, so it brings back anything about pets.",
        },
        { type: "p", text: "So it is rewritten first: “How much is the deposit for a flat with pets?” Every chat needs this. It is called *query rewriting*, and people use that name for most of what follows too." },
        { type: "step", id: "restated" },
        { type: "note", title: "What the chat model gets", text: "Only the search sees the rewrite. The model that answers gets the conversation and your own words." },
        {
          type: "sum",
          costs: "Every follow-up costs one short call to the chat model before the search can begin.",
          without: "Skip it when there is no conversation.",
        },
      ],
    },
    {
      id: "clean-up",
      title: "Cleaning up: query normalization",
      blocks: [
        {
          type: "p",
          text: "In “Hi, could you maybe look up what the PTO policy says for Dec?” three words matter, and the search reads the rest as well. Simple rules can fix that without a model:",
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
          text: "Word search gains most. Meaning search forgives typos better, but it does not know your abbreviations.",
        },
        {
          type: "sum",
          costs: "Cleaning up by rules needs no model and next to no time.",
          without: "Leave it out where people ask in whole sentences and use the words of the files.",
          here: either("Here a question is searched for as it was typed. Word search skips very common words and cuts off endings in any case.", "Here a question is searched for as it was typed. In Build, the stage [The question](build:question) has “Clean it up” and “Your own abbreviations”, and nothing that corrects spelling. Word search skips very common words and cuts off endings in any case."),
        },
      ],
    },
    {
      id: "wordings",
      title: "Other wordings: multi-query",
      blocks: [
        {
          type: "p",
          text: "The file may put it differently. A chat model writes a few other wordings, each one is searched, and the lists are [merged like the two searches](learn:step-merge), so a passage found for several of them ranks high.",
        },
        { type: "step", id: "reworded" },
        {
          type: "p",
          text: "It helps when files and people use different words, but it can drift. [A paper on RAG-Fusion](https://arxiv.org/abs/2402.03367), which is this with the lists merged by place, saw answers go off topic because a wording did.",
        },
        {
          type: "sum",
          costs: "Other wordings cost one call to the chat model before the search, and a search for each wording.",
          without: "Skip them for names, numbers and exact terms.",
          here: either("A search waits no longer than {site/wait_for_wordings:count} seconds for them.", "A search waits no longer than {site/wait_for_wordings:count} seconds for other wordings. In Build, they are in the stage [The question](build:question), and you choose how many."),
        },
      ],
    },
    {
      id: "imagined",
      title: "An imagined answer: HyDE",
      blocks: [
        {
          type: "p",
          text: "A question does not look like its answer, and your files hold the answers. So a chat model makes one up and the search looks for real passages like it. HyDE is short for [hypothetical document embeddings](https://arxiv.org/abs/2212.10496).",
        },
        {
          type: "p",
          text: "It does not matter if the guess is wrong. “The deposit is two months’ rent” still pulls up the deposit passage, which has the real figure. The made-up text only goes to meaning search and is never shown.",
        },
        {
          type: "p",
          text: "It does matter when the model knows nothing about the subject. Asked about something only your files know, it writes about something else and takes the search with it.",
        },
        {
          type: "sum",
          costs: "Each imagined answer costs one call to the chat model.",
          without: "Skip it when questions already use the files’ words, or when only your files know the subject.",
          here: either("Here it is off by default, and the admin can turn it on beside or in place of other wordings.", "An imagined answer is off unless the admin turns it on. In Build, “An imagined answer” is in the stage [The question](build:question)."),
        },
      ],
    },
    {
      id: "wider",
      title: "Wider questions, smaller questions",
      blocks: [
        { type: "p", text: "Sometimes the question is fine but no single passage answers it. Then you search for related questions too." },
        {
          type: "ways",
          ways: [
            { name: "The wider question too", term: "step-back prompting", text: "Also searches for [the general matter behind your question](https://arxiv.org/abs/2310.06117). Useful when a detail only makes sense with its background.", costs: "One call, and one more search." },
            { name: "Split it", term: "query decomposition", text: "Splits “compare A and B” into a search for A and one for B. The parts can also run [one after another](https://arxiv.org/abs/2210.03350), each using the answer before it.", costs: "One call, and a search for each part." },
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
          text: "One model call can write the wordings, the wider question and the parts together, so you wait once.",
        },
        {
          type: "sum",
          costs: "These cost a call before the search, more searches, and more passages competing for the few places in the prompt.",
          without: "If most questions ask for one fact, skip them.",
          here: either("Here a question is searched for whole. You can split one by hand, asking about A, then B, then the difference.", "Here a question is searched as a whole. In Build, [The question](build:question) can add “The wider question too” or “Split it”. By hand, ask about A, then B, then the difference."),
        },
      ],
    },
    {
      id: "routing",
      title: "Choosing the way: query routing",
      blocks: [
        {
          type: "p",
          text: "“Thank you” and “make that shorter” need no search. Other questions need certain files, or several searches. Deciding this from the question is *routing*.",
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
          text: "Or ask back. “Which contract do you mean?” is often better than a good answer about the wrong one.",
        },
        {
          type: "sum",
          costs: "The risk is that a needed search is skipped, and the model answers from memory.",
          without: "When in doubt, search, since one search too many costs little.",
          here: either("This site searches for every question, and you choose the files yourself, with “Look in”.", "This site searches for every question, and you pick the files with “Look in”. Build’s [The question](build:question) can route “By rules” or “By the chat model”."),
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
            { name: "Straying from the question", term: "query drift", text: "A rewording shifts the meaning, and you get a fluent answer to a different question." },
            { name: "Waiting", term: "latency", text: "The search waits for the model on every question, even ones that were fine." },
            { name: "Paying", term: "cost", text: "Extra calls cost money or quota. With one call before the search and one for the answer, the same limit covers half as many questions." },
          ],
        },
        { type: "p", text: "Do it in this order:" },
        {
          type: "list",
          numbered: true,
          items: [
            "Restate follow-ups. Without that, a conversation does not work.",
            "Collect failed questions and check why. If the right passage was found but too far down, the problem is probably not the wording.",
            "Try rules before a model.",
            "Turn on one way at a time, and ask all of your [test questions](/learn/retrieval-metrics#test-set) again, also those that worked before.",
            "Always search the original question too, so a bad rewording cannot replace it.",
            "Show what was searched for, so people can spot a misread.",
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
      text: "Do it by hand. In Ask, choose “Passages only”, ask the same thing in two ways, and compare which passages come up. Then ask a question and a short follow-up, such as “And how much is it?”, press “How this answer was made”, and see which words were added.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "In Build, under “The question”, turn on “Other wordings”, type a question about your files and press “Compare”. Which passages only turn up with them, and are they on topic? It tells you first how many model calls this takes.",
      href: stageHref("question"),
      label: "Go to Build",
    },
  ),
  build: "Restating follow-ups, cleaning up, your own abbreviations, other wordings, imagined answers, the wider question, splitting and routing can each be turned on there, and most of them tried on a question before you save.",
  measured: {
    by: [],
    not: "None of these has been measured here, and whether they help depends on your files and on how people ask.",
  },
};
