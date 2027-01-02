import type { WrittenChapter } from "@/lib/learn/course";
import { either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "what-is-rag",
  line: "RAG finds passages in your files and has a language model answer from them.",
  able: "say whether RAG suits your texts, and find where a wrong answer came from.",
  head: {
    title: "What is RAG, and when to use it",
    description: "What retrieval-augmented generation (RAG) is, why a language model needs it, how it compares with fine-tuning and long prompts, and seven ways it fails.",
  },
  about: "rag",
  sections: [
    {
      id: "idea",
      title: "The idea in one picture",
      blocks: [
        {
          type: "p",
          text: "A language model has never read your files. With RAG, a program looks through them for the passages (chunks) that fit your question and sends those to the model along with the question. The model answers from them.",
        },
        { type: "figure", of: "idea", caption: "A search runs first. The model gets the few passages it turns up and cites them by number." },
        {
          type: "p",
          text: "So RAG has two halves. Each file is read once, cut into passages and stored so it can be searched. Then every question finds its passages (*retrieval*) and the answer is written from them (*generation*). All the steps are listed under [What happens to a file](learn:file) and [What happens to a question](learn:question).",
        },
        { type: "example", question: "food", citation: 1, text: "From [the example on the home page](/#example), where you can open every step. The search is real. No chat model wrote the answer. It was written in advance, from the passages." },
        {
          type: "p",
          text: "The model itself does not change. You can ask about a new file straight away, and a deleted one stops turning up.",
        },
        { type: "note", title: "The words", text: "The model that writes is a large language model (LLM), called the [chat model](learn:chat-model) here. A [passage](learn:chunk) is what most people call a chunk." },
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
            { name: "It does not know your files", term: "private data", text: "Your contracts, notes and manuals were not in its training. With RAG the relevant passages are in front of it when it answers." },
            { name: "It stops at a date", term: "knowledge cutoff", text: "It only knows what was in its training data when that was collected. Your files can change any day." },
            { name: "It makes things up", term: "hallucination", text: "It writes whatever is likely to come next, which can be wrong. With passages to work from, this happens less and is easier to spot, but it still happens." },
          ],
        },
        {
          type: "p",
          text: "That is why sources matter. With a passage number after a sentence you can check it, and without one you have to take the model’s word for it.",
        },
        { type: "note", title: "Where the name is from", text: "The name comes from [a 2020 paper by Lewis and others](https://arxiv.org/abs/2005.11401)." },
      ],
    },
    {
      id: "or",
      title: "RAG, fine-tuning, or the whole text in the prompt",
      blocks: [
        { type: "p", text: "There are three ways to get a model to use your own texts." },
        {
          type: "ways",
          ways: [
            {
              name: "Look it up",
              term: "RAG",
              text: "Passages are found fresh for every question. This suits many files, files that change or that not everyone may read, and answers that must name their source.",
              costs: "A search per question, and code you have to build and maintain.",
            },
            {
              name: "Teach it",
              term: "fine-tuning",
              text: "You train the model further on your own examples, which changes the model. Good for a writing style, or a task that is always the same. A fact learned this way has no source to show. [One comparison](https://arxiv.org/abs/2312.05934) found RAG better, both on facts the model already knew and on new ones.",
              costs: "A training run, and another one when the facts change.",
            },
            {
              name: "Send everything",
              term: "long context",
              text: "Put the whole text in the prompt and skip the search. Fine for one text that is short enough. [One study](https://arxiv.org/abs/2407.16833) found that long prompts answered better on average, and that RAG was far cheaper.",
              costs: "You pay for the whole text on every question.",
            },
          ],
        },
        {
          type: "p",
          text: "You can combine them, since a fine-tuned model can still be given passages. If you have to start with one, send a single short text whole, and switch to search once there are many.",
        },
        {
          type: "p",
          text: "On research papers here, ten passages of the largest size tried held the answer to {how-many-passages/papers_answered_with_10_size_2000:share} of the questions. They came to {how-many-passages/papers_chars_with_10_size_2000:chars}, and a whole paper averages {how-many-passages/papers_chars_in_a_file:count}. Whether reading that much makes answers better or worse has not been measured.",
        },
      ],
    },
    {
      id: "arrange",
      title: "Ways to arrange it: fixed, agentic, or with checks",
      blocks: [
        { type: "p", text: "Who decides when to search? [LangChain’s documentation](https://docs.langchain.com/oss/python/langchain/retrieval) describes three setups." },
        {
          type: "ways",
          ways: [
            {
              name: "Straight: search once, answer once",
              term: "2-step RAG",
              text: either(
                "One search and one answer, so you know what to expect. This site does that.",
                "One search and one answer, so you know what to expect. This site does that until you choose another way in Build.",
              ),
              costs: "One search and one call to the chat model.",
            },
            {
              name: "The model decides",
              term: "agentic RAG",
              text: either(
                "The model gets search as a tool. It chooses whether to look something up, in which words, and when it has read enough. Good when one fact is needed to find the next.",
                "The model gets search as a tool. It says what to look for next and in which words, or that it has enough. Good when one fact is needed to find the next.",
              ),
              costs: "More calls, time and money, and you cannot know how much in advance.",
            },
            {
              name: "Checks in between",
              term: "hybrid RAG",
              text: "The order is fixed, but a step can check the one before it. Is the question clear? Do the passages fit? Does the answer stick to them? If not, it goes back.",
              costs: "A call or a model for each check.",
            },
          ],
        },
        {
          type: "p",
          text: more(
            "Start with the first. Add the others only for failures you have seen. [Advanced RAG](/learn/advanced-rag) covers them.",
            "In [Build](/build) you can put every choice from file to answer into your own *pipeline* and save it. Under [Several steps](build:steps) are “The model decides” and “Look again if it was poor”, which adds a check in between.",
          ),
        },
        { type: "note", title: "Two meanings of “hybrid”", text: "Hybrid *RAG* mixes arrangements, as here. Hybrid *search* runs a search by words and one by meaning and merges what they find. See [Both, merged](learn:step-merge)." },
      ],
    },
    {
      id: "fails",
      title: "Seven places where it goes wrong",
      blocks: [
        { type: "p", text: "Any step can make an answer wrong. [A 2024 paper by Barnett and others](https://arxiv.org/html/2401.05856) lists seven failures. For each, here is where to look under *How this answer was made*." },
        {
          type: "ways",
          numbered: true,
          ways: [
            { name: "It is not in your files", term: "content missing", text: "The model should say so. If none of the passages found is about your question, add a file that is." },
            { name: "It was found, but too far down", term: "not ranked high enough", text: more(
              "Look for it below the last passage that was sent. [Send more passages](learn:step-sent_on), or have the best ones [read a second time](learn:step-second_reading).",
              "In Build, both are choices of a pipeline, in the stages [What is sent](build:sent) and [Second reading](build:second_reading).",
            ) },
            { name: "It was found, but not sent", term: "not in the prompt", text: "A passage can drop out on the way to the prompt, at [the merge](learn:step-merge) or, in some systems, because the prompt is full. [The prompt](learn:step-prompt) shows exactly what was sent." },
            { name: "It was sent, and the model missed it", term: "not picked out", text: "There was too much around it, or another passage disagreed. Send fewer passages and see if the answer changes." },
            { name: "It has the wrong form", term: "wrong format", text: more(
              "You asked for a table and got sentences. That is a job for the instructions.",
              "In Build, “Your own instructions” are in the stage [The answer](build:answer).",
            ) },
            { name: "It is too general, or too detailed", term: "wrong level of detail", text: "True, but no use to you. Say in the question who is asking and why." },
            { name: "It is only a part", term: "incomplete", text: more(
              "The answer was spread over several passages and some were left out. Ask for one part at a time.",
              "In Build, “Split it” does that, in the stage [The question](build:question).",
            ) },
          ],
        },
        {
          type: "p",
          text: "The first three are search problems and the other four writing problems, so check the prompt first. If the answer is not in it, a better chat model will not help.",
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
      text: "Then open Build and go through its twelve stages in order. Each shows what you can change and what it costs. Nothing changes in Ask until you save a pipeline and use it there.",
      href: "/build",
      label: "Go to Build",
    },
  ),
  measured: {
    by: ["how-many-passages"],
    not: "RAG against fine-tuning or a long prompt has not been measured here, and the seven failures have not been counted. Those parts come from the linked pages.",
  },
};
