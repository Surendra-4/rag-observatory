import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "chunking",
  term: "chunking",
  line: "Search works on short pieces of your files (chunks), so how you cut them decides what it can find.",
  able: "choose a passage size and a way of cutting, and check the cuts on your own files.",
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
          text: "Why cut at all? A text gets one vector (a list of numbers, next chapter) however long it is, so a whole contract ends up with a vague one. The chat model should also get only the parts that matter.",
        },
        {
          type: "p",
          text: "Small chunks match precisely but can miss the lines that explain them. Large ones keep that context, but one vector has to cover several subjects.",
        },
        { type: "step", id: "cut" },
        {
          type: "p",
          text: "The answer depends on how you count. In [an experiment on this site](/findings/chunk-size) with research papers, five passages of {chunk-size/largest_size:chars} held the answer to {chunk-size/papers_recall_at_5_merged_size_3000:share} of the questions, and five of {chunk-size/default_size:count} to {chunk-size/papers_recall_at_5_merged_size_500:share}. But the large ones are over six times as much text. Give both the same prompt length and the order flips:",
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
          text: "*Overlap* is text repeated from the previous passage, so that a sentence near a cut keeps some context. In the same experiment, leaving out the {chunk-size/default_overlap:chars} used here made no clear difference. Repeating a quarter of each passage gained {chunk-size/wikipedia_size_500_overlap_125_recall_at_5_vs_default_overlap_points:plain} points in the first five, for about a fifth more passages.",
        },
        {
          type: "note",
          title: "Characters or tokens",
          text: either(
            "Many guides count in [tokens](learn:token) and start near 500 of them, which is 2,000 to 2,500 characters of English. The embedding model here reads only the first {chunk-size/tokens_read_by_the_model:count} tokens of a passage, so half of such a passage would be left out of its vector. A model that reads further may do better with larger passages. This site has not tried one.",
            "Many guides count in [tokens](learn:token) and start near 500 of them, which is 2,000 to 2,500 characters of English. The model here reads only the first {chunk-size/tokens_read_by_the_model:count} tokens of a passage, so half of such a passage would be left out of its vector. A model that reads further may do better with larger passages. “bge-small” reads about twice as far, and Build has it in [Turning into vectors](build:vectors).",
          ),
        },
        {
          type: "note",
          title: "What others found",
          text: "[One study](https://arxiv.org/abs/2505.21700) found that passages of 64 to 128 tokens suited short facts, and 512 to 1,024 tokens broader questions.",
        },
        {
          type: "sum",
          costs: "Each passage has a vector to make and store. A million characters make {chunk-size/passages_per_million_chars_size_200:count} passages at {chunk-size/smallest_size:chars}, {chunk-size/passages_per_million_chars_size_500:count} at {chunk-size/default_size:count} and {chunk-size/passages_per_million_chars_size_1000:count} at 1,000.",
          without: "If a text fits in the prompt whole, do not cut it.",
          here: either("You can try another cut on a file of your own without storing anything.", "In Build, [Cutting into passages](build:cutting) lets you try a cut on a file first without storing anything."),
        },
      ],
    },
    {
      id: "where",
      title: "Where to cut: length, sentences, breaks, headings, meaning",
      blocks: [
        { type: "p", text: "The size is only a limit. Where a passage ends inside it is another choice." },
        { type: "figure", of: "ways-to-cut", caption: "The same made-up text cut four ways, into passages of up to 120 characters. The coloured lines are cuts." },
        {
          type: "ways",
          ways: [
            { name: "By length", term: "fixed-size chunking", text: "Cuts every so many characters or tokens. Passages come out equal, but many start or end mid-sentence." },
            { name: "Whole sentences", term: "sentence splitting", text: either(
              "Adds sentences until the next would not fit, and splits only a sentence longer than a whole passage. This is how this site cuts.",
              "Adds sentences until the next would not fit, and splits only a sentence longer than a whole passage. This is the default here and in Build.",
            ) },
            { name: "At the largest break", term: "recursive chunking", text: "Splits at paragraphs, then lines, then words. It follows the writer’s structure, though a heading can end up with the passage before it. It is [LangChain](https://docs.langchain.com/oss/python/integrations/splitters)’s default." },
            { name: "By headings", term: "structure-aware chunking", text: "One passage per section, with long ones split further, so each is about one thing and can carry its heading. It needs headings that your loader keeps. Markdown, web pages and Word files have them, but PDFs do not." },
            { name: "Where the subject changes", term: "semantic chunking", text: "Makes a vector for each sentence and cuts where the next one is unusually different ([LlamaIndex](https://developers.llamaindex.ai/python/framework/module_guides/loading/node_parsers/modules/) cuts at the largest 5 in 100 jumps by default). [One study](https://arxiv.org/abs/2410.13070) found that the gains do not reliably pay for the cost.", costs: "About one more vector for every sentence." },
            { name: "A model picks the cuts", term: "agentic chunking", text: "A chat model decides where each passage ends. It found the most in [a test by Chroma](https://www.trychroma.com/research/evaluating-chunking), which makes a vector database.", costs: "Calls to a chat model for all of the text." },
          ],
        },
        {
          type: "p",
          text: "Tables and code have no sentences. Cut tables between rows, with the column names in every passage, and code between functions.",
        },
        {
          type: "sum",
          costs: "The first four ways are quick and need no model. The last two run one over the whole text, again after every change.",
          without: "If your files are short notes that are each about one thing, the way of cutting hardly matters.",
          here: either("", "Build’s [Cutting into passages](build:cutting) has the first five of these ways."),
        },
      ],
    },
    {
      id: "small-large",
      title: "Search small, send large: parent-child retrieval",
      blocks: [
        {
          type: "p",
          text: "Search small passages, and send the chat model the bigger piece around each match.",
        },
        {
          type: "ways",
          ways: [
            { name: "The piece it belongs to", term: "parent-child retrieval, auto-merging", text: "Cut into large pieces, then cut each into small ones. A matching small piece brings in the large one, either always or, as in [LlamaIndex](https://developers.llamaindex.ai/python/examples/retrievers/auto_merging_retriever/), once over half of its parts are found.", costs: "More passages to keep and compare, and longer prompts." },
            { name: "Send the neighbours too", term: "sentence window", text: "Send each match with the text just before and after it. [The original form](https://developers.llamaindex.ai/python/examples/node_postprocessor/metadatareplacementdemo/) gave every sentence its own vector. The method works with ordinary passages too.", costs: "Longer prompts, and in that form a vector for every sentence." },
          ],
        },
        {
          type: "p",
          text: "Compare with care. Bigger pieces mean more text, which holds the answer more often whatever the method, so give both sides the same prompt length, as in the table above.",
        },
        {
          type: "sum",
          without: "Skip it when passages make sense on their own, as in a FAQ.",
          here: either("Here answers are written from the passages that were found, without their surroundings.", "This site sends only the matched passages. In Build, “Search small, send large” is under [Cutting into passages](build:cutting) and “Send the neighbours too” under [What is sent](build:sent)."),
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
            { name: "The file’s name or the headings in front", term: "contextual chunk headers", text: "The file name or headings are put before the passage when its vector is made. Cheap, and only as good as those names.", costs: "Some of the words that the embedding model reads." },
            { name: "A line written by a model", term: "contextual retrieval", text: "A chat model reads the file and writes 50 to 100 tokens on what each passage is about. [Anthropic](https://www.anthropic.com/news/contextual-retrieval), whose method this is, reports 35% fewer misses, and 49% fewer with a word search beside it.", costs: "One call to a chat model for every passage." },
            { name: "Read first, cut later", term: "late chunking", text: "Embed [the whole text at once](https://arxiv.org/abs/2409.04701), then take each passage’s vector from that pass, so it carries some of the surrounding context.", costs: either(
              "A model that reads long texts. The one on this site stops at {chunk-size/tokens_read_by_the_model:count} tokens.",
              "A model that reads long texts. The one that the site uses stops at {chunk-size/tokens_read_by_the_model:count} tokens.",
            ) },
          ],
        },
        {
          type: "sum",
          without: "If ten passages you read all name their subject, skip all three.",
          here: either("This site searches a passage as it stands.", "Here a passage is searched as it stands. In Build, the stage [Turning into vectors](build:vectors) has the first of these three, as “The file’s name in front” and “The headings in front”. The other two are not there."),
        },
      ],
    },
    {
      id: "statements",
      title: "Statements and summaries: propositions and RAPTOR",
      blocks: [
        { type: "p", text: "Two methods search text that a model wrote about the file." },
        {
          type: "ways",
          ways: [
            { name: "Single statements", term: "propositions", text: "A chat model [rewrites the text](https://arxiv.org/abs/2312.06648) as short standalone facts, and you search those.", costs: "Calls to a chat model for all of the text." },
            { name: "Summaries in a tree", term: "RAPTOR", text: "Group and summarise related passages, summarise the summaries, and [search every level](https://arxiv.org/abs/2401.18059). It helps with questions about a whole text.", costs: "The same, for every level." },
          ],
        },
        {
          type: "p",
          text: "What matches is then the model’s wording, so keep a link back to the passage and cite that.",
        },
        {
          type: "sum",
          costs: "Both need new model calls whenever a file changes.",
          without: "Leave both out until plain passages fail on questions that matter to you.",
          here: either("This site does neither.", "This site does neither, and Build does not have them either."),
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
            "Pick the prompt length first, and compare sizes at that length, not by number of passages.",
            "Start with sentence-based passages of {chunk-size/default_size:chars} and a small overlap. With prompts of {chunk-size/prompt_of_3000:chars} and more, no other size was as much as a point better in the experiment here.",
            "Read ten passages. If one makes no sense alone, put the title in front before you make them bigger.",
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
      text: "Then in Build, under “Cutting into passages”, pick “By headings” or “At the largest break” and press “Show the cuts”. Read three passages in a row and compare with sentence cutting.",
      href: stageHref("cutting"),
      label: "Go to Build",
    },
  ),
  build: "The way of cutting, the size, the larger piece around a match, and the file’s name or the headings in front can be chosen there for files of your own.",
  measured: {
    by: ["chunk-size", "how-many-passages"],
    not: "Only size and overlap have been measured here, with one embedding model, in English. The rest comes from the linked pages.",
  },
};
