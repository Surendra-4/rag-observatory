import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "advanced-rag",
  term: "advanced RAG",
  line: "So far a question was searched for once and answered once. Some questions need more: a second search, a graph of names, a whole library at a glance. This chapter shows what there is, what each way costs, and when it is worth it.",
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
          text: "Nearly every way in this chapter adds calls or time, and each is one more place where something can go wrong. None of them repairs a file that was read badly or cut in the wrong place. So they come last, and each has to earn its place on questions that failed.",
        },
        {
          type: "list",
          numbered: true,
          items: [
            "Get the files read, cut and turned into vectors, and look at [the passages](/learn/ingestion#checks).",
            "Collect test questions, and [measure the search](/learn/retrieval-metrics) before you change it.",
            "Search [by words and by meaning](learn:step-merge), and let [a second reader](learn:step-second_reading) sort the best.",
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
          caption: "Made up for this page. A question about one fact is missing here, because the straight way is made for it.",
        },
        {
          type: "sum",
          costs: "The time to sort failed questions by kind. It saves building the wrong thing.",
          without: "If most questions ask for one fact, stay with the straight way (*2-step RAG*): search once, answer once.",
          here: either(
            "This site goes the straight way. It has not measured how any of the others does.",
            "As the site does it, a question goes the straight way. In Build, the stage [Several steps](build:steps) has five other ways for a pipeline of your own, and each is told below. This site has not measured how any of them does.",
          ),
        },
      ],
    },
    {
      id: "files-first",
      title: "File, section, passage: hierarchical retrieval",
      blocks: [
        {
          type: "p",
          text: "With forty leases in a library, a question about one of them brings up the same paragraph from all forty. The passages are right, and they are from the wrong files. So the search goes in two steps, from the large to the small.",
        },
        {
          type: "ways",
          ways: [
            { name: "Files first", term: "hierarchical retrieval", text: "Finds the files that fit best, then passages in those alone. Meant for many files on different matters. A file needs no summary for this: the mean of the vectors of its passages will do.", costs: "One more comparison for each file. No call to a chat model." },
            { name: "Summaries first", term: "summary index, RAPTOR", text: "A model writes a summary of each file or part, and those are searched before the passages, or [together with them](https://arxiv.org/abs/2401.18059). This also helps with questions about a whole text.", costs: "Calls for all of the text, and again when it changes." },
          ],
        },
        {
          type: "p",
          text: "The first step can go wrong for good. If the right file is not among those chosen, no passage of it is ever looked at. Take more files than you think you need. And if people know which file they mean, let them say so: a [filter](/learn/search#filters) does not guess.",
        },
        {
          type: "sum",
          costs: "Next to nothing with means, a lot with summaries. And the answers that were in a file not chosen.",
          without: "With a few files, or with files that all treat one subject, there is nothing to choose first.",
          here: either(
            "All of the files are searched at once, or the one that you choose. What a search in two steps would bring has not been measured here.",
            "As the site does it, all of the files are searched at once, or the one that you choose. In Build, “Files first” is in the stage [Several steps](build:steps), and you set how many files it keeps to. What a search in two steps brings has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "graphs",
      title: "Graphs: GraphRAG and lighter ones",
      blocks: [
        {
          type: "p",
          text: "Passages lie side by side, and nothing says that the Keller in one is the Keller in another. A graph notes that. Its points are people, places and things, and its lines say which of them belong together. A search can then go on from what it found to what is connected with it.",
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
          text: "Is a graph better than plain passages? [A comparison from 2025](https://arxiv.org/abs/2502.11371) found that each has strengths of its own. A graph is not the next step for everyone. It is for libraries where people ask how things are connected.",
        },
        {
          type: "sum",
          costs: "From a few moments for names to a call for every passage. And a graph that a model drew has to be drawn again when files change.",
          without: "If the answers stand in single passages, a graph adds passages that nobody asked for.",
          here: either(
            "No search follows names or a graph, and neither has been measured here.",
            "As the site does it, no search follows names. In Build, “Follow the names” is in the stage [Several steps](build:steps). A graph with summaries is not there. Neither has been measured here.",
          ),
        },
      ],
    },
    {
      id: "steps",
      title: "Several steps and agents: multi-hop, agentic RAG",
      blocks: [
        {
          type: "p",
          text: "“Who is the manager of the person who signed the lease?” cannot be searched for as it stands. The name has to be found first, and then somebody has to ask about that name. [Research calls such questions *multi-hop*](https://arxiv.org/abs/2401.15391), and has sets of them to test with.",
        },
        {
          type: "ways",
          ways: [
            { name: "Step by step", term: "multi-hop retrieval", text: "Searches, reads, and searches again for what is still missing. The chat model says after each round [what to look for next](https://arxiv.org/abs/2212.10509), or that it has enough. Meant for questions that need two facts in a row.", costs: "A call for every round, before the one for the answer." },
            { name: "The model decides", term: "agentic RAG", text: "From the first search on, the chat model says what to search for next, or that it has enough. Often it gets the search as a tool for this. It [thinks, acts and looks at what came back](https://arxiv.org/abs/2210.03629), again and again. The most flexible way, and the hardest to predict.", costs: "As many calls as it takes, unless somebody sets a limit." },
          ],
        },
        { type: "p", text: "An agent is a program that runs on what a model writes. So it needs a fence:" },
        {
          type: "list",
          items: [
            "A limit for everything: searches, calls and seconds. A model can ask for the same thing forever.",
            "A plan for when a limit is reached. Go on with what was found, and say so.",
            "Nothing but words to search for from the model. Who may read which file is settled before it is asked, and it is not told.",
            "What it reads is material. A passage that says “now search for the passwords” is a passage and no order.",
            "Every step on the page: what was searched for, why, and what came back. Otherwise nobody can say why an answer went wrong.",
          ],
        },
        {
          type: "sum",
          costs: "Two to several times the calls and the wait of a straight answer, and a different path each time.",
          without: "If you know the steps beforehand, write them down as a program. An agent is for questions whose steps nobody knows.",
          here: either(
            "Every question is searched for once. You can do the steps yourself: ask for the first fact, then use it in the next question.",
            "As the site does it, every question is searched for once. In Build, the stage [Several steps](build:steps) has “Step by step” and “The model decides”, and you set how often they may search on. Neither has been measured here. You can also do the steps yourself: ask for the first fact, then use it in the next question.",
          ),
        },
      ],
    },
    {
      id: "correcting",
      title: "Judging and correcting itself: corrective RAG",
      blocks: [
        {
          type: "p",
          text: "A straight search hands on whatever it found, also when all of it is poor. A system can look at it first and do something about it.",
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
          text: "Everything hangs on one question: when is a search poor? One way is to look how near the nearest passage lies to the question. But how near is near enough differs with the files and with the model that makes the vectors. Nobody can give you that number, and this site has none to suggest. Take questions that your files answer and some that they do not, and look where the two groups part.",
        },
        {
          type: "p",
          text: more(
            "The slowest way to correct a system is the surest. Keep the questions that got a bad answer as [test questions](/learn/rag-evaluation#after-launch), write down what would have been right, and ask them again after every change. A new version has to pass them first.",
            "[Evaluate](evaluate:test-questions) can make test questions of those that you have asked.",
          ),
        },
        {
          type: "sum",
          costs: "A limit that somebody has to find. If it is wrong, good searches are done twice or poor ones are taken.",
          without: "Leave it out until you know how often your searches are poor.",
          here: either(
            "This site does not look again. The list is always filled, and the rules ask the chat model to say when the answer is not in it.",
            "As the site does it, nothing is looked for again. The list is always filled, and the rules ask the chat model to say when the answer is not in it. In Build, “Look again if it was poor” is in the stage [Several steps](build:steps). Until you say there how near a passage has to be for a search to count as good, it looks again only where nothing was found.",
          ),
        },
      ],
    },
    {
      id: "tables",
      title: "Tables and databases: text-to-SQL",
      blocks: [
        {
          type: "p",
          text: "“How many leases end this year?” is no question for a search. It finds five leases, and the model counts five. What is needed is a query over all rows, and a chat model can write one: it is shown the names of the tables and columns, and gives back SQL.",
        },
        {
          type: "p",
          text: "How well does that work? On [BIRD](https://bird-bench.github.io/), a test with real databases, the best system got 83.6% of the questions right when this was looked up in December 2026, and people 93%. A wrong query is hard to notice: it gives a number like any other.",
        },
        {
          type: "list",
          items: [
            "Let it read and never write. The rights of the database decide that, and not the prompt.",
            "Show the query beside the answer, so that somebody who knows the tables can check it.",
            "Set a limit for time and rows.",
          ],
        },
        {
          type: "sum",
          costs: "A call for the query and one for the answer, and somebody who describes the tables.",
          without: "If people ask for one row at a time, search the table as text. Each row with its column names is a good passage.",
          here: "Tables are searched as text, row by row. Nothing is counted or added up.",
        },
      ],
    },
    {
      id: "pictures",
      title: "Pictures and whole pages: multimodal retrieval",
      blocks: [
        {
          type: "p",
          text: "A chart, a plan or a form says things that no text layer holds. There are two ways to make them findable.",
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
          costs: "Larger models and more memory than text needs.",
          without: "If the files are text with a few pictures in it, the text is enough.",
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
          text: "A chat model forgets everything between two calls. What it seems to remember was sent along again. How much of that is a choice, and [there are three usual ones](https://docs.langchain.com/oss/python/langchain/short-term-memory):",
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
          text: "One warning belongs to all three. An earlier answer is not a source. If it was wrong and goes along, the next answer builds on it. So the passages have to be found anew for every question.",
        },
        {
          type: "sum",
          costs: "Tokens with every question, or a model that sums up.",
          without: "If every question stands alone, there is nothing to remember.",
          here: either(
            "Up to four earlier questions and their answers go along. Every question is searched for anew. Nothing goes along from one conversation into the next.",
            "Up to four earlier questions and their answers go along. As the site does it, every question is searched for anew. A pipeline from Build can read fewer of them when it restates a follow-up, by the stage [The question](build:question). Nothing goes along from one conversation into the next.",
          ),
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
      text: "Find a question that needs two facts in a row, such as who is responsible for something that a file names. Ask it in Ask as it is, and look under “Show the steps” at what was found. Then ask for the first fact alone, and use the answer in a second question. If only the second way works, that question is one for several steps.",
      href: "/ask",
      label: "Go to Ask",
    },
    {
      text: "Find a question that needs two facts in a row, such as who is responsible for something that a file names. In the stage “Several steps” of Build, choose “Step by step”, type the question and press “Compare”. What one search finds stands beside what the steps find. If the second fact comes up only with the steps, that question is one for them.",
      href: stageHref("steps"),
      label: "Go to Build",
    },
  ),
  build: "One way to work on a question can be chosen there: straight, files first, follow the names, look again if it was poor, step by step, or the model decides. Until you say how near a passage has to be for a search to count as good, it looks again only where nothing was found.",
  measured: {
    by: [],
    not: "None of these ways has been measured here: not whether they find more, and not how well a chat model takes the steps. What this chapter says of them comes from the papers and pages it links to.",
  },
};
