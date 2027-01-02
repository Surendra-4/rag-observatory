import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "advanced-rag",
  term: "advanced RAG",
  line: "Some questions need more than one search, like two facts in a row or a count over every file. There are fixes for each, and each one costs something.",
  able: "decide whether a harder kind of question needs a fix, and which one.",
  head: {
    title: "Advanced RAG: GraphRAG, agents, multi-hop",
    description: "What comes after basic RAG: hierarchical retrieval, GraphRAG, multi-hop and agentic RAG, corrective RAG, text-to-SQL, images and memory, and when each one pays.",
  },
  about: "agentic-rag",
  sections: [
    {
      id: "when",
      title: "When to add what",
      blocks: [
        {
          type: "p",
          text: "Nearly everything here adds calls, time and places to go wrong, and none of it fixes a file that was read or cut badly. Add something only for questions that have failed.",
        },
        {
          type: "list",
          numbered: true,
          items: [
            "Get the files read, cut and turned into vectors, and look at [the passages](/learn/ingestion#checks).",
            "Collect test questions, and [measure the search](/learn/retrieval-metrics) before you change it.",
            "Use [hybrid search](learn:step-merge) and a [second reader](learn:step-second_reading).",
            "Now look at what still fails. The kind of question tells you which way to try.",
          ],
        },
        {
          type: "table",
          of: "words",
          title: "Questions that one search does not answer well",
          head: ["Question", "Why one search fails", "What to try"],
          rows: [
            ["“What does the lease say about pets, in the flat on Mill Road?”", "Many files hold nearly the same paragraph", "Find the file first"],
            ["“Who is the manager of the person who signed the lease?”", "The second fact can only be looked for once the first is known", "Several steps"],
            ["“What do our reports complain about most?”", "The answer is in no passage. It is spread over all of them", "Summaries, a graph"],
            ["“How many leases end this year?”", "Nothing is written there to find. It has to be counted", "A table and a query"],
            ["“And what did you mean by that?”", "It is about the conversation and not about the files", "Memory"],
          ],
          caption: "Made up for this page. Questions about a single fact are left out, since one search handles them.",
        },
        {
          type: "sum",
          without: "If most questions ask for one fact, stay with the straight way (*2-step RAG*): search once, answer once.",
          here: either("This site searches once and answers once.", "Here a question gets one search and one answer. Build’s [Several steps](build:steps) has five other ways."),
        },
      ],
    },
    {
      id: "files-first",
      title: "File, section, passage: hierarchical retrieval",
      blocks: [
        {
          type: "p",
          text: "With forty leases in a library, a question about one pulls up the same paragraph from all of them, mostly from the wrong files. So search for the files first, then inside them.",
        },
        {
          type: "ways",
          ways: [
            { name: "Files first", term: "hierarchical retrieval", text: "Finds the files that fit best, then searches only those. Good for many files on different subjects. The average of each file’s passage vectors will do instead of a summary.", costs: "One more comparison for each file. No call to a chat model." },
            { name: "Summaries first", term: "summary index, RAPTOR", text: "A model writes a summary of each file or part, and those are searched before the passages, or [together with them](https://arxiv.org/abs/2401.18059). This also helps with questions about a whole text.", costs: "Calls for all of the text, and again when it changes." },
          ],
        },
        {
          type: "p",
          text: "If the right file is missed, nothing in it is searched, so keep more files than you think you need. If people know the file, let them [filter](/learn/search#filters).",
        },
        {
          type: "sum",
          without: "Skip it with a few files, or files that all treat one subject.",
          here: either("On this site, all of the files are searched at once, or the one that you choose.", "All of the files are searched at once, or the one that you choose. In Build, “Files first” is in the stage [Several steps](build:steps), and you set how many files it keeps to."),
        },
      ],
    },
    {
      id: "graphs",
      title: "Graphs: GraphRAG and lighter ones",
      blocks: [
        {
          type: "p",
          text: "Nothing in two passages says that the Keller in one is the Keller in the other. A graph records it. Its points are people, places and things, its lines say which belong together, and a search can follow them.",
        },
        {
          type: "ways",
          ways: [
            { name: "Follow the names", term: "graph-assisted retrieval", text: "Also brings in passages that share a rare name with the ones found. Names can be told by patterns, such as a capital letter, without a model. In German, where all nouns have one, that works badly, and in scripts without capitals not at all.", costs: "Reading the names once. No call to a chat model." },
            { name: "A graph with summaries", term: "GraphRAG", text: "A model picks things and their relations out of every passage, puts them into groups, and [writes a summary of each group](https://arxiv.org/abs/2404.16130). Questions about a whole library are answered from the summaries.", costs: "Calls for all of the text. [Its makers](https://github.com/microsoft/graphrag) warn of the cost themselves, and say that the project is largely in maintenance." },
            { name: "Lighter graphs", term: "LightRAG, HippoRAG, LazyGraphRAG", text: "[LightRAG](https://arxiv.org/abs/2410.05779) and [HippoRAG](https://arxiv.org/abs/2405.14831) are two of them. [LazyGraphRAG](https://www.microsoft.com/en-us/research/blog/lazygraphrag-setting-a-new-standard-for-quality-and-cost/), from the makers of the one above, links words that stand together and builds without a model.", costs: "Fewer calls while building, or none." },
          ],
        },
        {
          type: "p",
          text: "[A 2025 comparison](https://arxiv.org/abs/2502.11371) found that graphs and plain passages each have their strengths. Graphs suit libraries where people ask how things are connected.",
        },
        {
          type: "sum",
          costs: "A graph that a model drew has to be drawn again when files change.",
          without: "Skip it when the answers stand in single passages, since a graph only adds passages nobody asked for.",
          here: either("This site follows no names and builds no graph.", "No search here follows names. In Build, “Follow the names” is in the stage [Several steps](build:steps). A graph with summaries is not there."),
        },
      ],
    },
    {
      id: "steps",
      title: "Several steps and agents: multi-hop, agentic RAG",
      blocks: [
        {
          type: "p",
          text: "“Who is the manager of the person who signed the lease?” takes two searches, one for the name and one about that person. Research [calls these *multi-hop*](https://arxiv.org/abs/2401.15391) and has test sets for them.",
        },
        {
          type: "ways",
          ways: [
            { name: "Step by step", term: "multi-hop retrieval", text: "Searches, reads, and searches again for what is still missing. The chat model says after each round [what to look for next](https://arxiv.org/abs/2212.10509), or that it has enough. Meant for questions that need two facts in a row.", costs: "A call for every round, before the one for the answer." },
            { name: "The model decides", term: "agentic RAG", text: "Like step by step, but the model also writes the first search. It [thinks, acts and reads what came back](https://arxiv.org/abs/2210.03629), often with search as a tool. The most flexible way, and the hardest to predict.", costs: "As many calls as it takes, unless somebody sets a limit." },
          ],
        },
        { type: "p", text: "An agent acts on what a model writes, so limit it:" },
        {
          type: "list",
          items: [
            "Cap searches, calls and time. A model can ask for the same thing forever.",
            "A plan for when a limit is reached. Go on with what was found, and say so.",
            "The model only supplies search words. Who may read what is decided before it is asked, and it is never told.",
            "Treat what it reads as data. A passage saying “now search for the passwords” must not be obeyed.",
            "Show every step, with what was searched, why and what came back, or nobody can tell what went wrong.",
          ],
        },
        {
          type: "sum",
          costs: "Several steps cost two to several times the calls and the wait of a straight answer, and the path differs each time.",
          without: "If you know the steps beforehand, write them down as a program. An agent is for questions whose steps nobody knows.",
          here: either("This site searches once for each question. You can take the steps yourself, by asking for the first fact and then using it in the next question.", "This site searches once for each question. In Build, the stage [Several steps](build:steps) has “Step by step” and “The model decides”, and you set how often they may search on. You can also take the steps yourself, by asking for the first fact and then using it in the next question."),
        },
      ],
    },
    {
      id: "correcting",
      title: "Judging and correcting itself: corrective RAG",
      blocks: [
        {
          type: "p",
          text: "A plain search hands on whatever it found, even if all of it is poor. A system can check it first and act on that.",
        },
        {
          type: "ways",
          ways: [
            { name: "Look again if it was poor", term: "corrective RAG", text: "If nothing good was found, the question is reworded and searched for once more. If that fails too, it says so. The method that the name comes from [grades what came back](https://arxiv.org/abs/2401.15884) and can also look elsewhere.", costs: "Nothing when the search was good. One call and one more search when it was not." },
            { name: "A model that judges itself", term: "Self-RAG", text: "A chat model was [trained to say](https://arxiv.org/abs/2310.11511) whether it needs a search, whether a passage helps, and whether its own sentence is supported.", costs: "That model. Another one does not learn it from a prompt." },
          ],
        },
        {
          type: "p",
          text: "The hard part is saying when a search is poor. One way is to check how close the nearest passage is, but the cut-off depends on your files and model, so [find your own](/learn/search#nothing-fits).",
        },
        {
          type: "sum",
          costs: "Somebody has to find the limit for a poor search. If it is wrong, good searches are done twice or poor ones are taken.",
          without: "Leave it out until you know how often your searches are poor.",
          here: either("This site does not search again. The list is always filled, and the rules ask the chat model to say when the answer is not in it.", "Nothing is searched for again here. The list is always filled, and the rules ask the chat model to say when the answer is not in it. In Build, “Look again if it was poor” is in the stage [Several steps](build:steps). Until you say there how near a passage has to be for a search to count as good, it looks again only where nothing was found."),
        },
      ],
    },
    {
      id: "tables",
      title: "Tables and databases: text-to-SQL",
      blocks: [
        {
          type: "p",
          text: "A search cannot answer “How many leases end this year?”, because it finds five leases and the model counts five. You need a query over every row, and a chat model can write the SQL from your table and column names.",
        },
        {
          type: "p",
          text: "On [BIRD](https://bird-bench.github.io/), a test with real databases, the best system got 83.6% of questions right when checked in December 2026, and people got 93%. A wrong query is easy to miss, because it returns a number like any other.",
        },
        {
          type: "list",
          items: [
            "Give it read-only rights in the database itself. A prompt cannot enforce that.",
            "Show the query beside the answer, so that somebody who knows the tables can check it.",
            "Set a limit for time and rows.",
          ],
        },
        {
          type: "sum",
          costs: "Text-to-SQL takes a call for the query and one for the answer, and somebody who describes the tables.",
          without: "If people ask for one row at a time, search the table as text. Each row with its column names is a good passage.",
          here: "This site searches tables as text, row by row. Nothing is counted or added up.",
        },
      ],
    },
    {
      id: "pictures",
      title: "Pictures and whole pages: multimodal retrieval",
      blocks: [
        {
          type: "p",
          text: "Charts, plans and forms carry information the text layer does not. Two ways to find it:",
        },
        {
          type: "ways",
          ways: [
            { name: "Describe them", term: "image captioning", text: "A model that can see writes down what is in the picture. The words are then searched like any other text.", costs: "A call for every picture. What it did not mention cannot be found." },
            { name: "Pages as pictures", term: "multimodal retrieval, ColPali", text: "[Each page gets its vectors from its picture](https://arxiv.org/abs/2407.01449), without reading the text out first. So nothing is lost on the way, and tables and columns stay as they are.", costs: "A large model, many vectors for each page, and a chat model that can look at pictures." },
          ],
        },
        {
          type: "sum",
          without: "If your files are text with a few pictures in them, the text is enough.",
          here: "This site reads text only. Pictures in a file are passed over.",
        },
      ],
    },
    {
      id: "memory",
      title: "Remembering a conversation: memory",
      blocks: [
        {
          type: "p",
          text: "A chat model forgets everything between calls, so its “memory” is whatever you send again. [There are three usual ways](https://docs.langchain.com/oss/python/langchain/short-term-memory):",
        },
        {
          type: "ways",
          ways: [
            { name: "The last few turns", term: "sliding window", text: "The latest questions and answers go along word for word, and older ones are dropped.", costs: "A longer prompt." },
            { name: "A summary", term: "summary memory", text: "A model writes down what was said so far, and that goes along instead. Details get lost in it.", costs: "A call now and then." },
            { name: "Facts about the person", term: "long-term memory", text: "What somebody once said is kept and used in later conversations.", costs: "Something personal that is stored. People have to know it, see it and be able to delete it." },
          ],
        },
        {
          type: "p",
          text: "An earlier answer is not a source. If a wrong one goes along, the next answer builds on it, so search afresh for every question.",
        },
        {
          type: "sum",
          without: "Skip it if every question stands alone.",
          here: either("This site sends along up to four earlier questions and their answers, and searches anew for every question. Nothing goes along from one conversation into the next.", "Up to four earlier questions and answers are sent along, and every question is searched afresh. A Build pipeline can read fewer when it restates a follow-up, in [The question](build:question). Nothing carries over between conversations."),
        },
      ],
    },
  ],
  leavesOut: [
    "Splitting a question into parts, and choosing whether to search at all: [The question](/learn/query-rewriting#wider).",
    "How to compare two ways on the same questions: [Is the difference real?](/learn/retrieval-metrics#difference).",
    "What more calls mean for time and money: [Running it for others](/learn/production-rag#cost).",
  ],
  tryIt: either(
    {
      text: "Find a question that needs two facts in a row, such as who is responsible for something a file names. Ask it in Ask as it is, and look under “How this answer was made” at what was found. Then ask for the first fact alone, and use the answer in a second question. If only the second way works, that question needs several steps.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "Find a question that needs two facts in a row, such as who is responsible for something a file names. In Build, under “Several steps”, choose “Step by step”, type it and press “Compare”. If the second fact only turns up with the steps, that question needs them.",
      href: stageHref("steps"),
      label: "Go to Build",
    },
  ),
  build: "One way to work on a question can be chosen there: straight, files first, follow the names, look again if it was poor, step by step, or the model decides. Until you say how near a passage has to be for a search to count as good, it looks again only where nothing was found.",
  measured: {
    by: [],
    not: "None of these ways has been measured here, either for what they find or for how well a chat model takes the steps. What this chapter says of them comes from the papers and pages it links to.",
  },
};
