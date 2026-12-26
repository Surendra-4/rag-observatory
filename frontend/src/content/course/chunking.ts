import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "chunking",
  term: "chunking",
  line: "Files are cut into short passages (chunks) before anything is searched. A search finds passages and an answer cites them, so what was cut badly is hard to find and hard to use.",
  head: {
    title: "Chunking strategies for RAG, explained",
    description: "How to cut files into chunks for RAG: chunk size and overlap, by length, sentence, heading or meaning, small-to-big. What each costs, and what was measured.",
  },
  about: "chunking",
  sections: [
    {
      id: "size",
      title: "Size and overlap",
      blocks: [
        {
          type: "p",
          text: "Why cut at all? The model that makes vectors gives a text one vector, however long the text is. One vector for a whole contract stands for everything in it, and so for nothing in particular. And the chat model should get the lines that matter, not all your files.",
        },
        {
          type: "p",
          text: "A small passage is about one thing and is found precisely, but it may lack the lines that explain it. A large one brings those lines along, and its one vector has to stand for several subjects.",
        },
        { type: "step", id: "cut" },
        {
          type: "p",
          text: "Which size is best depends on how you count. [In an experiment on this site](/findings/chunk-size) with research papers, five passages of {chunk-size/largest_size:chars} held the answer to {chunk-size/papers_recall_at_5_merged_size_3000:share} of the questions, and five of {chunk-size/default_size:count} to {chunk-size/papers_recall_at_5_merged_size_500:share}. But the large ones are more than six times as much text. With the length of the prompt held the same, the order turns round:",
        },
        {
          type: "table",
          title: "How often the answer was in a prompt of 3,000 characters",
          head: ["Passage size", "Research papers", "Wikipedia articles"],
          rows: [
            ["200 characters", "{chunk-size/papers_in_3000_chars_merged_size_200:share}", "{chunk-size/wikipedia_in_3000_chars_merged_size_200:share}"],
            [either(
              "500 characters, the size here",
              "500 characters, as the site does it",
            ), "{chunk-size/papers_in_3000_chars_merged_size_500:share}", "{chunk-size/wikipedia_in_3000_chars_merged_size_500:share}"],
            ["1,000 characters", "{chunk-size/papers_in_3000_chars_merged_size_1000:share}", "{chunk-size/wikipedia_in_3000_chars_merged_size_1000:share}"],
            ["2,000 characters", "{chunk-size/papers_in_3000_chars_merged_size_2000:share}", "{chunk-size/wikipedia_in_3000_chars_merged_size_2000:share}"],
            ["3,000 characters", "{chunk-size/papers_in_3000_chars_merged_size_3000:share}", "{chunk-size/wikipedia_in_3000_chars_merged_size_3000:share}"],
          ],
          caption: "From the finding *What chunk size should you choose?*, with {chunk-size/papers_questions:count} questions on papers and {chunk-size/wikipedia_questions:count} on Wikipedia.",
        },
        {
          type: "p",
          text: "The *overlap* is the text that a passage repeats from the one before, so that a sentence beside a cut keeps some of its surroundings. In the same experiment, leaving out the {chunk-size/default_overlap:chars} used here made no clear difference. Repeating a quarter of each passage gained {chunk-size/wikipedia_size_500_overlap_125_recall_at_5_vs_default_overlap_points:plain} points in the first five, for about a fifth more passages.",
        },
        {
          type: "note",
          title: "Characters or tokens",
          text: either(
            "Many guides count in [tokens](learn:token) and start near 500 of them, which is 2,000 to 2,500 characters of English. The embedding model here reads only the first {chunk-size/tokens_read_by_the_model:count} tokens of a passage, so half of such a passage would be missing from its vector. A model that reads further may do better with larger passages. This site has not tried one.",
            "Many guides count in [tokens](learn:token) and start near 500 of them, which is 2,000 to 2,500 characters of English. The embedding model that the site uses reads only the first {chunk-size/tokens_read_by_the_model:count} tokens of a passage, so half of such a passage would be missing from its vector. A model that reads further may do better with larger passages. In Build, “bge-small” reads about twice as far, in the stage [Turning into vectors](build:vectors). This site has not measured what that brings.",
          ),
        },
        {
          type: "note",
          title: "What others found",
          text: "[One study](https://arxiv.org/abs/2505.21700) found that passages of 64 to 128 tokens suited short facts, and 512 to 1,024 tokens broader questions.",
        },
        {
          type: "sum",
          costs: "Small passages are many passages, each with a vector to make, keep and compare. A million characters make {chunk-size/passages_per_million_chars_size_200:count} passages at {chunk-size/smallest_size:chars}, {chunk-size/passages_per_million_chars_size_500:count} at {chunk-size/default_size:count} and {chunk-size/passages_per_million_chars_size_1000:count} at 1,000.",
          without: "A text that fits into the prompt whole need not be cut.",
          here: either(
            "Whoever runs the server sets both, for all files. Anyone can try another cut on a file of their own, without storing it.",
            "As the site does it, whoever runs the server sets both, for all files. In Build, the stage [Cutting into passages](build:cutting) sets both for a pipeline of your own, which then gets passages of its own. You can try a cut on one of your files there before you save it, and nothing of that is stored.",
          ),
        },
      ],
    },
    {
      id: "where",
      title: "Where to cut: length, sentences, breaks, headings, meaning",
      blocks: [
        { type: "p", text: "The size says how long a passage may get. Where exactly it ends is a choice of its own." },
        { type: "figure", of: "ways-to-cut", caption: "One made-up text, cut in four ways into passages of up to 120 characters. A line in color is a cut." },
        {
          type: "ways",
          ways: [
            { name: "By length", term: "fixed-size chunking", text: "Cuts after a set number of characters or tokens, wherever that is. All passages are equally long, and many begin and end inside a sentence." },
            { name: "Whole sentences", term: "sentence splitting", text: either(
              "Fills a passage with sentences until the next one would not fit. No sentence is broken unless it is longer than a passage. This is how this site cuts.",
              "Fills a passage with sentences until the next one would not fit. No sentence is broken unless it is longer than a passage. This is how the site cuts while you choose nothing else.",
            ) },
            { name: "At the largest break", term: "recursive chunking", text: "Cuts between paragraphs where it can, else between lines, else between words. Passages then tend to follow the order the writer gave the text, but a heading can end up with the passage before it. It is the default of [LangChain](https://docs.langchain.com/oss/python/integrations/splitters)." },
            { name: "By headings", term: "structure-aware chunking", text: "Makes a passage of each section, and cuts a long section further. A passage is then about one thing and can carry its heading. The file has to say what a heading is: Markdown, web pages and Word files do, and a PDF does not. And whatever reads the file has to keep them." },
            { name: "Where the subject changes", term: "semantic chunking", text: "Turns each sentence into a vector, and cuts where what comes next is unusually unlike what came before. [LlamaIndex](https://developers.llamaindex.ai/python/framework/module_guides/loading/node_parsers/modules/) cuts at the largest 5 in 100 of such jumps unless told otherwise. [One study](https://arxiv.org/abs/2410.13070) found that the gains do not consistently pay for the cost.", costs: "About one more vector for every sentence." },
            { name: "A model picks the cuts", term: "agentic chunking", text: "A language model is shown the text and says where to cut. It found the most in [a test by Chroma](https://www.trychroma.com/research/evaluating-chunking), which makes a vector database.", costs: "Calls to a chat model for all of the text." },
          ],
        },
        {
          type: "p",
          text: "Tables and program code have no sentences to go by. A table is best cut between rows, with the names of its columns in every passage, and code between functions.",
        },
        {
          type: "sum",
          costs: "The first four take no model and hardly any time. The last two read the whole text with a model, once more after every change.",
          without: "If your files are short notes that are each about one thing, the way of cutting hardly matters.",
          here: either(
            "This site cuts at whole sentences, and has not measured the other ways against that.",
            "As the site does it, files are cut at whole sentences. In Build, the stage [Cutting into passages](build:cutting) has the first five of these ways for a pipeline of your own. How the others do beside whole sentences has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "small-large",
      title: "Search small, send large: parent-child retrieval",
      blocks: [
        {
          type: "p",
          text: "A small passage is easy to find and hard to understand alone. A large one is the other way round. So the two jobs can be given to two pieces of text: small passages are searched, and the larger piece around the match is sent to the chat model.",
        },
        {
          type: "ways",
          ways: [
            { name: "The piece it belongs to", term: "parent-child retrieval, auto-merging", text: "The text is cut into large pieces, and each of those into small ones. When small ones are found, the large one takes their place: always, or as in [LlamaIndex](https://developers.llamaindex.ai/python/examples/retrievers/auto_merging_retriever/) once more than half of its parts were found.", costs: "More passages to keep and compare, and longer prompts." },
            { name: "Send the neighbors too", term: "sentence window", text: "What stands before and after a match is sent with it. In the form that gave this its name, [every sentence has a vector of its own](https://developers.llamaindex.ai/python/examples/node_postprocessor/metadatareplacementdemo/). It works with whole passages too.", costs: "Longer prompts, and in that form a vector for every sentence." },
          ],
        },
        {
          type: "p",
          text: "Take care when you compare. Sending large pieces sends more text, and more text holds the answer more often whatever the method. Give both sides a prompt of the same length, as in the table above.",
        },
        {
          type: "sum",
          costs: "More vectors than large passages alone, and fewer pieces that fit into the prompt.",
          without: "Leave it out where a passage can be understood by itself, as with entries in a list of questions and answers.",
          here: either(
            "Answers on this site are written from the passages that were found, without their surroundings. It has not measured what this would change.",
            "As the site does it, answers are written from the passages that were found, without their surroundings. In Build, “Search small, send large” is in the stage [Cutting into passages](build:cutting), and “Send the neighbors too” in the stage [What is sent](build:sent). What either of them changes has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "knows-where",
      title: "A passage that knows where it is from: contextual retrieval",
      blocks: [
        {
          type: "p",
          text: "“It ends after two years, unless one side objects.” What ends? The heading said so, and the cut has left it behind, as under *At the largest break* in the drawing above. Neither search can find this passage for a question about the lease, because nothing in it says *lease*. There are three ways to give it back.",
        },
        {
          type: "ways",
          ways: [
            { name: "The file’s name or the headings in front", term: "contextual chunk headers", text: "The name of the file, or the headings that a passage stands under, are read before its text when its vector is made. This is the cheap form, and it is as good as those names and headings are.", costs: "Some of the words that the embedding model reads." },
            { name: "A line written by a model", term: "contextual retrieval", text: "A chat model reads the file and writes 50 to 100 tokens on what each passage is about. [Anthropic](https://www.anthropic.com/news/contextual-retrieval), whose method this is, reports 35% fewer misses, and 49% fewer with a word search beside it.", costs: "One call to a chat model for every passage." },
            { name: "Read first, cut later", term: "late chunking", text: "The embedding model reads [the whole text at once](https://arxiv.org/abs/2409.04701), and the vectors of the passages are taken from that reading. Each then holds something of what stood around it.", costs: either(
              "A model that reads long texts. The one on this site stops at {chunk-size/tokens_read_by_the_model:count} tokens.",
              "A model that reads long texts. The one that the site uses stops at {chunk-size/tokens_read_by_the_model:count} tokens.",
            ) },
          ],
        },
        {
          type: "sum",
          costs: "From nothing for a name or a heading to one model call a passage. With a thousand passages, that is a thousand calls.",
          without: "Leave it out if your passages name their subject anyway. Read ten of them, and you will know.",
          here: either(
            "This site searches a passage as it stands, and has not measured any of the three.",
            "As the site does it, a passage is searched as it stands. In Build, the stage [Turning into vectors](build:vectors) has the first of these three, as “The file’s name in front” and “The headings in front”. The other two are not there. None of the three has been measured here.",
          ),
        },
      ],
    },
    {
      id: "statements",
      title: "Statements and summaries: propositions and RAPTOR",
      blocks: [
        { type: "p", text: "Two methods go further and search text that a model has written about the file." },
        {
          type: "ways",
          ways: [
            { name: "Single statements", term: "propositions", text: "A model [rewrites the text](https://arxiv.org/abs/2312.06648) as short facts, each of which can be understood alone, and those are searched.", costs: "Calls to a chat model for all of the text." },
            { name: "Summaries in a tree", term: "RAPTOR", text: "Passages that belong together are grouped and summarized, the summaries are grouped again, and [all levels are searched](https://arxiv.org/abs/2401.18059). This helps with questions about a whole text, which no single passage answers.", costs: "The same, for every level." },
          ],
        },
        {
          type: "p",
          text: "What is found is then not what your file says, but what a model made of it. Keep the way back to the passage, and cite that.",
        },
        {
          type: "sum",
          costs: "A chat model reads every file whole, and again when the file changes.",
          without: "Leave both out until simple passages have been shown to fail on questions that matter to you.",
          here: either(
            "This site does neither, and has not measured them.",
            "This site does neither, and Build does not have them. They have not been measured here.",
          ),
        },
      ],
    },
    {
      id: "start",
      title: "Where to start",
      blocks: [
        {
          type: "list",
          numbered: true,
          items: [
            "Decide how much text the prompt may hold. Compare sizes at that length, and not by the number of passages.",
            "Begin with whole sentences, {chunk-size/default_size:chars} and a small overlap. In prompts of {chunk-size/prompt_of_3000:chars} and more, no other size was as much as a point better in the experiment here.",
            "Read ten passages. Can each be understood without its neighbors? If not, give them their title before you make them larger.",
            "Look up how much your embedding model reads before you go past 1,000 characters.",
            "Change one thing at a time, and ask the same questions again after each change.",
          ],
        },
      ],
    },
  ],
  leavesOut: [
    "How the text gets out of a file in the first place: [Read the file](learn:step-read).",
    "How a passage becomes a vector, and what that holds: [Turn into vectors](learn:step-embed).",
    "How many passages to send: [Searching](learn:step-sent_on).",
  ],
  tryIt: either(
    { experiments: ["first-file"] },
    {
      experiments: ["first-file"],
      text: "Then go on in Build. In the stage “Cutting into passages”, choose another place for a passage to end, such as “By headings” or “At the largest break”, and press “Show the cuts”. Your file stands there with a number at every cut. Read three passages in a row, and compare them with how whole sentences cut the same page.",
      href: stageHref("cutting"),
      label: "Go to Build",
    },
  ),
  build: "The way of cutting, the size, the larger piece around a match, and the file’s name or the headings in front can be chosen there for files of your own.",
  measured: {
    by: ["chunk-size", "how-many-passages"],
    not: more(
      "Only size and overlap have been measured here, with one embedding model and with texts in English. For the other ways of cutting, this chapter says what is commonly done and what others report.",
      NOT_YET,
    ),
  },
};
