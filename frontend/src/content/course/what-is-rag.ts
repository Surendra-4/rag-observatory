import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "what-is-rag",
  line: "Retrieval-augmented generation (RAG) means searching a set of texts first, then having a language model write the answer from the passages that were found.",
  head: {
    title: "What is RAG, and when to use it",
    description: "Retrieval-augmented generation (RAG) in plain words: why a language model needs it, RAG or fine-tuning or a long prompt, and seven places where it goes wrong.",
  },
  about: "rag",
  sections: [
    {
      id: "idea",
      title: "The idea in one picture",
      blocks: [
        {
          type: "p",
          text: "A language model learned to write from texts that other people chose. Yours were not among them. With RAG a program looks in your files for the passages that fit a question, and hands them to the model together with it. The model then answers from what it has just been given to read.",
        },
        { type: "figure", of: "idea", caption: "The question goes to a search first. The model reads the few passages that were found, and puts the number of a passage behind what it takes from it." },
        {
          type: "p",
          text: "So there are two halves. The first happens once for each file: it is read, cut into passages and stored so that it can be searched. The second happens for every question: the passages are found (*retrieval*), and the answer is written from them (*generation*). All steps of both are listed under [What happens to a file](learn:file) and [What happens to a question](learn:question).",
        },
        { type: "example", question: "food", citation: 1, text: "From [the example on the home page](/#example), where every step of this answer can be opened. The search is real. No chat model wrote the answer: it was written in advance, from the passages." },
        {
          type: "p",
          text: "The model itself stays as it was. Add a file, and it can be asked about at once. Delete it, and no search finds it any more.",
        },
        { type: "note", title: "The words", text: "The model that writes is a large language model (LLM), here called the [chat model](learn:chat-model). A [passage](learn:chunk) is a piece of a file, usually called a chunk." },
      ],
    },
    {
      id: "why",
      title: "Why a model needs it",
      blocks: [
        { type: "p", text: "A language model on its own has three gaps." },
        {
          type: "ways",
          ways: [
            { name: "It does not know your files", term: "private data", text: "Your contracts, notes and manuals were not in its training. With RAG it reads the lines that matter while it answers." },
            { name: "It stops at a date", term: "knowledge cutoff", text: "It knows what its training texts said when they were gathered. A file can be replaced on any day." },
            { name: "It makes things up", term: "hallucination", text: "It writes what is likely to come next, and that can be false. With passages to go by this is rarer and easier to notice, but it is not ruled out." },
          ],
        },
        {
          type: "p",
          text: "The third gap is why the source matters as much as the answer. A statement with the number of a passage behind it can be checked on the spot. One without has to be believed.",
        },
        { type: "note", title: "Where the name is from", text: "“Retrieval-augmented generation” is the name that [a paper by Lewis and others](https://arxiv.org/abs/2005.11401) gave it in 2020." },
      ],
    },
    {
      id: "or",
      title: "RAG, fine-tuning, or the whole text in the prompt",
      blocks: [
        { type: "p", text: "There are three ways to have a model use texts that it was not trained on." },
        {
          type: "ways",
          ways: [
            {
              name: "Look it up",
              term: "RAG",
              text: "The passages that fit are found anew for each question. This suits many files, files that change, files that not everyone may read, and answers that have to name their source.",
              costs: "A search for every question, and a program that has to be built and looked after.",
            },
            {
              name: "Teach it",
              term: "fine-tuning",
              text: "The model is trained further on examples of yours, which changes the model. This suits a manner of writing or a task that is always the same. A fact that was learned in this way has no source to show. [One comparison](https://arxiv.org/abs/2312.05934) found RAG better both for facts the model knew and for new ones.",
              costs: "A training run, and another one when the facts change.",
            },
            {
              name: "Send everything",
              term: "long context",
              text: "The whole text goes into the prompt, and nothing has to be searched. This suits one text that is short enough. [One study](https://arxiv.org/abs/2407.16833) found that models with a long prompt answered better on average, and that RAG was far cheaper.",
              costs: "All of the text is read again, and paid for, with every question.",
            },
          ],
        },
        {
          type: "p",
          text: "They can be combined: a model that was trained to write in your manner can still be handed passages. If you have to begin with one, send a single short text whole, and search as soon as there are many.",
        },
        {
          type: "p",
          text: "This site has measured one side of the third way. Ten passages of the largest size it tried held the answer to {how-many-passages/papers_answered_with_10_size_2000:share} of the questions about research papers. But they were {how-many-passages/papers_chars_with_10_size_2000:chars}, and a whole paper has {how-many-passages/papers_chars_in_a_file:count} on average. Whether an answer gets better or worse with that much to read, it has not measured.",
        },
      ],
    },
    {
      id: "arrange",
      title: "Ways to arrange it: fixed, agentic, or with checks",
      blocks: [
        { type: "p", text: "Who decides that a search is made, and when? [LangChain’s documentation](https://docs.langchain.com/oss/python/langchain/retrieval) tells three arrangements apart." },
        {
          type: "ways",
          ways: [
            {
              name: "Straight: search once, answer once",
              term: "2-step RAG",
              text: either(
                "Every question is searched for once, and one answer is written from what came up. You know beforehand what will happen. This site works in this way.",
                "Every question is searched for once, and one answer is written from what came up. You know beforehand what will happen. On this site a question goes this way while you choose nothing else.",
              ),
              costs: "One search and one call to the chat model.",
            },
            {
              name: "The model decides",
              term: "agentic RAG",
              text: either(
                "The model is given the search as a tool. It chooses whether to look something up, in which words, and when it has read enough. This can answer a question that needs one fact to look for the next.",
                "The model is given the search as a tool. It says what to search for next, and in which words, or that it has enough. This can answer a question that needs one fact to look for the next.",
              ),
              costs: "More calls, more time and more money, and nobody can say beforehand how much.",
            },
            {
              name: "Checks in between",
              term: "hybrid RAG",
              text: "The order is fixed, but a step may look at the one before. Is the question clear? Do these passages fit? Does the answer keep to them? If not, it goes back.",
              costs: "A call or a model for each check.",
            },
          ],
        },
        {
          type: "p",
          text: more(
            "Begin with the first. It shows you which questions fail and why, and the other two are worth their price only for failures that you have seen. [Beyond the straight line](/learn/advanced-rag) goes through them.",
            "In [Build](/build) you put together a *pipeline* of your own: every choice on the way from a file to an answer, kept under a name. It can go another way than “Straight”. The stage [Several steps](build:steps) has “The model decides” and, as a check in between, “Look again if it was poor”.",
          ),
        },
        { type: "note", title: "Two meanings of “hybrid”", text: "Hybrid *RAG* mixes arrangements, as here. Hybrid *search* runs a search by words and one by meaning and merges what they find. See [Both, merged](learn:step-merge)." },
      ],
    },
    {
      id: "fails",
      title: "Seven places where it goes wrong",
      blocks: [
        { type: "p", text: "A wrong answer can have its cause at any step. [A paper by Barnett and others](https://arxiv.org/html/2401.05856) from 2024 lists seven. Beside each stands what to look at on this site, under *Show the steps*." },
        {
          type: "ways",
          numbered: true,
          ways: [
            { name: "It is not in your files", term: "content missing", text: "Then the model should say so. If no passage that was found is about your question, add the file that is." },
            { name: "It was found, but too far down", term: "not ranked high enough", text: more(
              "Look for it below the last passage that was sent. [Send more passages](learn:step-sent_on), or have the best ones [read a second time](learn:step-second_reading).",
              "In Build, both are choices of a pipeline, in the stages [What is sent](build:sent) and [Second reading](build:second_reading).",
            ) },
            { name: "It was found, but not sent", term: "not in the prompt", text: "A passage can get lost between the search and the prompt, in [the merge](learn:step-merge) or, in some systems, because the prompt is full. [The prompt](learn:step-prompt) shows what was sent, word for word." },
            { name: "It was sent, and the model missed it", term: "not picked out", text: "There was too much to read beside it, or another passage said otherwise. Send fewer passages, and see whether the answer changes." },
            { name: "It has the wrong form", term: "wrong format", text: more(
              "You asked for a table and got sentences. This is a matter of the instructions, and not of the search.",
              "In Build, “Your own instructions” are in the stage [The answer](build:answer).",
            ) },
            { name: "It is too general, or too detailed", term: "wrong level of detail", text: "The answer is true and of no use to you. Say in the question who asks and what for." },
            { name: "It is only a part", term: "incomplete", text: more(
              "The answer stood in several passages, and some were not sent or not used. Ask for the parts one at a time.",
              "In Build, “Split it” does that, in the stage [The question](build:question).",
            ) },
          ],
        },
        {
          type: "p",
          text: "The first three are failures of the search, and a better chat model does not repair them. The other four are failures of the writing, and a better search does not repair those. So read the prompt first. If the answer is not in it, the cause lies before the chat model, and if it is, after.",
        },
      ],
    },
  ],
  leavesOut: [
    "How a file is cut into passages, and how large they should be: [Cutting into passages](learn:step-cut).",
    "How passages are found: [Searching](learn:step-meaning_search).",
    "What the instructions to the chat model say: [The prompt](learn:step-prompt).",
    "How to tell whether it works, with numbers: [Measuring the search](/learn/retrieval-metrics) and [Measuring the answer](/learn/rag-evaluation).",
  ],
  tryIt: either(
    { experiments: ["answer-to-source"] },
    {
      experiments: ["answer-to-source"],
      text: "Then see what else could have happened on the way. Build has the twelve stages of a pipeline in the order of the work, and each stands as the site does it until you change it. Open one after the other, and read what there is to choose and what it costs. Nothing changes in Ask until you save a pipeline and use it there.",
      href: "/build",
      label: "Go to Build",
    },
  ),
  measured: {
    by: ["how-many-passages"],
    not: more(
      "This site has not compared RAG with fine-tuning or with a long prompt, and it has not counted how often each of the seven failures happens. What this chapter says of those comes from the pages it links to.",
      NOT_YET,
    ),
  },
};
