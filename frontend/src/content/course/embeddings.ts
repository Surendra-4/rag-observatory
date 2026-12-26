import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "embeddings",
  term: "embeddings",
  line: "A search by meaning compares lists of numbers, and a small model makes one for every passage and every question. This chapter shows what such a list holds, how to choose the model, and what its size costs.",
  head: {
    title: "Embeddings for RAG, explained",
    description: "What an embedding holds, how to choose an embedding model for RAG, input length, dimensions, Matryoshka and int8, many languages, SPLADE and ColBERT.",
  },
  about: "embedding",
  sections: [
    {
      id: "holds",
      title: "What a vector holds",
      blocks: [
        {
          type: "p",
          text: "A computer cannot compare what two texts mean, but it can compare numbers. So a model reads a text and gives back a list of them, always of the same length. The list is called a *vector*, and making it *embedding*. The model learned from many pairs of texts to give similar lists to texts that say similar things.",
        },
        { type: "figure", of: "alike", caption: "A question of the example on the home page, and three of the ten passages that meaning search found for it. The number says how alike the two vectors are: 1 would be the same direction." },
        {
          type: "p",
          text: "The first passage never says *food*, and still its vector lies closer to the question than any other. The last is about the Moon too, and about something else. But look at the numbers: from {example/alike/first:plain} to {example/alike/last:plain} is not far. They put passages in order. By themselves they do not say whether one answers the question.",
        },
        { type: "step", id: "embed" },
        {
          type: "p",
          text: "One vector has to stand for the whole passage. What it cannot hold is easily lost: a digit in a part number, a *not* in the middle of a sentence, the second of two subjects. [A paper from 2025](https://arxiv.org/abs/2508.21038) shows a limit of another kind: the length of the vectors bounds how many different sets of answers a search can tell apart, however good the model is.",
        },
        {
          type: "sum",
          costs: "One pass of the model for every passage when a file is added, and one for every question.",
          without: "A search by words needs no vectors. For names, codes and numbers it is the better one.",
          here: either(
            "Every passage and every question gets a vector of {site/dimension:count} numbers. In Indexes you can see them, and a map on which similar passages lie close together.",
            "As the site does it, every passage and every question gets a vector of {site/dimension:count} numbers. In Indexes you can see them, and a map on which similar passages lie close together. In Build, the stage [Turning into vectors](build:vectors) sets which model makes them for a pipeline of your own.",
          ),
        },
      ],
    },
    {
      id: "choosing",
      title: "Choosing a model, and what a ranking tells",
      blocks: [
        {
          type: "p",
          text: "There are very many of these models. The best known comparison is MTEB, the Massive Text Embedding Benchmark. Its first version tested models on [58 sets of data](https://arxiv.org/abs/2210.07316) and found that none of them won everywhere. The sets are public, and so they [find their way into what new models learn from](https://huggingface.co/blog/rteb). A high place is a reason to try a model, and no promise for your files.",
        },
        { type: "p", text: "Four questions narrow the choice before you test anything:" },
        {
          type: "list",
          numbered: true,
          items: [
            "Which languages do your files and your questions have?",
            "How far does the model read? It should take in a whole passage of the size you cut.",
            "Where does it run? On your own computer it has to be small enough. With a service, every passage and every question goes to another company.",
            "How many numbers does it give? All of them are kept for every passage.",
          ],
        },
        {
          type: "p",
          text: more(
            "Then take two or three, and ask your own questions. Mark which passages are right, count how often each model brings one of them up, and keep everything else the same. Twenty questions show only large differences.",
            "[Evaluate](/evaluate) counts this for two pipelines that differ in nothing but the model.",
          ),
        },
        { type: "p", text: "Two small models for English, side by side:" },
        {
          type: "ways",
          ways: [
            { name: "MiniLM", term: "all-MiniLM-L6-v2", text: "A small model that gives 384 numbers for each passage and [reads its first 256 word pieces](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), about 1,000 characters. It was made for English.", costs: "{server/minilm_1000:s} for a thousand passages, in a test on this site’s server." },
            { name: "bge-small", term: "bge-small-en-v1.5", text: "Also gives 384 numbers, but [reads about twice as far](https://huggingface.co/BAAI/bge-small-en-v1.5) into a passage. It was made for English too.", costs: "{server/bge_small_1000:s} for the same passages, in the same test." },
          ],
        },
        { type: "note", title: "About that test", text: "The test was made in December 2026, while the next version of this site was planned. Both models were rounded to eight bits a number, and the times are those of one processor. It says nothing about which of them finds more." },
        {
          type: "sum",
          costs: "A test with your own questions. It is the one part that nobody can do for you.",
          without: "To begin with, take a small model that fits your language. Change it when your own questions show that it fails.",
          here: either(
            "This site makes its vectors with all-MiniLM-L6-v2 unless whoever runs the server chose another. It has not compared models by what they find.",
            "As the site does it, vectors are made with all-MiniLM-L6-v2, unless whoever runs the server chose another. In Build, the stage [Turning into vectors](build:vectors) has both of the models above for a pipeline of your own. “Another model” takes a copy of the site on your own computer. This site has not compared models by what they find.",
          ),
        },
      ],
    },
    {
      id: "size",
      title: "How far it reads, how many numbers, how many bits",
      blocks: [
        {
          type: "p",
          text: "Three sizes decide what a model can do with a passage and what its vectors cost.",
        },
        {
          type: "p",
          text: either(
            "*How far it reads* (its *maximum sequence length*). What stands after the limit of a model has no effect on the vector, and no message says so. The model here reads {chunk-size/tokens_read_by_the_model:count} tokens. [On Wikipedia articles](/findings/chunk-size) that was all of a passage of {chunk-size/default_size:chars}, {chunk-size/wikipedia_read_by_model_size_2000:share} of the text in passages of two thousand, and {chunk-size/wikipedia_read_by_model_size_3000:share} in passages of three thousand. Other models read much further, [up to 8,192 tokens](https://developers.openai.com/api/docs/guides/embeddings) with those of OpenAI.",
            "*How far it reads* (its *maximum sequence length*). What stands after the limit of a model has no effect on the vector, and no message says so. The model that the site uses reads {chunk-size/tokens_read_by_the_model:count} tokens. [On Wikipedia articles](/findings/chunk-size) that was all of a passage of {chunk-size/default_size:chars}, {chunk-size/wikipedia_read_by_model_size_2000:share} of the text in passages of two thousand, and {chunk-size/wikipedia_read_by_model_size_3000:share} in passages of three thousand. Other models read much further, [up to 8,192 tokens](https://developers.openai.com/api/docs/guides/embeddings) with those of OpenAI.",
          ),
        },
        {
          type: "p",
          text: "*How many numbers.* More numbers can hold more, and all of them are kept and compared. Some models are trained so that [the first numbers carry the most](https://arxiv.org/abs/2205.13147) (*Matryoshka embeddings*), and then the others can be cut off. With a model that was not, do not cut: see the third line below.",
        },
        {
          type: "p",
          text: "*How many bits.* A number usually has {how-small/whole_bits:count} of them, and hardly needs that many. Rounded to eight bits (*int8*), a vector takes a quarter of its room.",
        },
        {
          type: "table",
          title: "How many of the true nearest ten passages a smaller vector still finds",
          head: ["What is kept", "Bytes", "Found"],
          rows: [
            ["All numbers, 8 bits each", "{how-small/rounded_8_bytes:count}", "{how-small/rounded_8:share}"],
            ["All numbers, 6 bits each", "{how-small/smallest_alone_bytes:count}", "{how-small/smallest_alone:share}"],
            ["A quarter of the numbers, whole", "{how-small/rounded_8_bytes:count}", "{how-small/fewer:share}"],
            ["A short code, after turning", "{how-small/short_bytes:count}", "{how-small/short_turned:share}"],
          ],
          caption: "From the finding *How small can a vector get before search suffers?*, with {how-small/passages:count} passages. A whole vector has {how-small/whole_bytes:count} bytes. The quarter that was kept is that of the directions in which the vectors differ most (PCA).",
        },
        {
          type: "note",
          title: "What others found",
          text: "In [a test by Hugging Face](https://huggingface.co/blog/embedding-quantization), which hosts such models, 8 bits a number kept about 99% of the quality and a single bit about 96%, when the best were checked again.",
        },
        {
          type: "sum",
          costs: "Memory for every passage, and time for every comparison. Rounding saves both and loses little. Cutting numbers off loses much, unless the model was made for it.",
          without: "With a few thousand passages, keep the whole vectors. They fit anywhere.",
          here: either(
            "Answers are found with whole vectors. In Indexes you can round your own and see what that misses.",
            "As the site does it, answers are found with whole vectors. A pipeline from Build that makes passages of its own keeps their vectors with {site/bits_of_a_pipeline:count} bits a number. In Indexes you can round your own and see what that misses.",
          ),
        },
      ],
    },
    {
      id: "languages",
      title: "Languages, and words before the text",
      blocks: [
        {
          type: "p",
          text: "A model knows the languages it learned from. In another one it still gives a vector, and the numbers mean little. A *multilingual* model was made for many languages, and [puts them all into one space](https://arxiv.org/abs/2402.03216). With such *multilingual embeddings*, a question in English can find a passage in Hindi. Word search cannot do that, because the two share no words.",
        },
        {
          type: "p",
          text: "Some models also expect a few words before the text, and not the same ones for a question and for a passage: “query:” before one and “passage:” before the other, or [a short instruction before the question alone](https://huggingface.co/BAAI/bge-small-en-v1.5). They learned with these words, so leaving them out changes the vectors. Nothing breaks when you forget them, and so the mistake is hard to notice.",
        },
        {
          type: "sum",
          costs: "A multilingual model is usually larger, and slower for it.",
          without: "If all files and all questions are in English, a model for English may do as well with less.",
          here: more(
            "The model of this site was made for English. Whoever runs a server of their own can choose a multilingual one, and where it is one of the E5 family the words before the text are put there by themselves.",
            "The two that Build has on the hosted site, in the stage [Turning into vectors](build:vectors), were both made for English.",
          ),
        },
      ],
    },
    {
      id: "other-kinds",
      title: "Weights for words, a vector for every word: SPLADE and ColBERT",
      blocks: [
        { type: "p", text: "One vector for a whole passage is the usual way, and not the only one." },
        {
          type: "ways",
          ways: [
            { name: "One vector for the text", term: "dense embedding", text: "All of the above. Small, quick to compare, and vague where a single word decides." },
            { name: "Weights for words", term: "learned sparse embeddings, SPLADE", text: "A model [gives a weight to words](https://arxiv.org/abs/2107.05720), also to some that the text does not contain. A passage on cars may get a weight for *vehicle*. It is then searched as in word search, and can say why it was found.", costs: "A model that reads every passage, where plain word search needs none." },
            { name: "A vector for every word", term: "late interaction, ColBERT", text: "Question and passage are [read apart, and compared word by word at the end](https://arxiv.org/abs/2004.12832). That is finer than one vector, and quicker than reading both together as [a second reading](learn:step-second_reading) does.", costs: "Many vectors for every passage." },
          ],
        },
        { type: "p", text: "There is also [a model that gives all three at once](https://arxiv.org/abs/2402.03216), so that a search can use them together." },
        {
          type: "sum",
          costs: "Another model or many times the memory, and a store that can hold such vectors.",
          without: "Leave both out while plain word search beside plain vectors finds what you need. The two repair much of each other’s weakness.",
          here: "This site keeps one vector for each passage and has a plain word search beside it. It has not tried the other two.",
        },
      ],
    },
    {
      id: "training",
      title: "Training your own: fine-tuning",
      blocks: [
        {
          type: "p",
          text: "A model that never saw the words of your trade puts them anywhere. It can be trained further on pairs: a question, and the passage that answers it. In every round [the passages of the other pairs serve as wrong answers](https://sbert.net/docs/sentence_transformer/loss_overview.html), so nobody has to write any.",
        },
        {
          type: "p",
          text: "The pairs are the work. They have to look like the questions people really ask, and some must be kept aside to see whether the training helped. After it, all vectors have to be made anew.",
        },
        {
          type: "sum",
          costs: "Pairs that somebody collects, a graphics card and hours of its time, and a model that you look after from then on.",
          without: "Leave it for last. First see whether another ready model, or the word search, already finds what is missing.",
          here: "This site does not train models, and has not measured what that brings.",
        },
      ],
    },
    {
      id: "changing",
      title: "Changing the model: re-embedding",
      blocks: [
        {
          type: "p",
          text: "Two models put the same text in different places, even when their vectors have the same length. A question from the new model compared with a passage from the old one gives a number, and the number means nothing. So a change of the model is a change of every vector.",
        },
        { type: "p", text: "Where people are searching meanwhile, [the change is made beside them](https://qdrant.tech/documentation/tutorials-operations/embedding-model-migration/):" },
        {
          type: "list",
          numbered: true,
          items: [
            "Make the new vectors beside the old ones, while everyone still searches the old.",
            "Ask both the same [test questions](/learn/retrieval-metrics#test-set), and compare what they find.",
            "Switch the search over in one step.",
            "Keep the old vectors for a while, so that there is a way back.",
          ],
        },
        {
          type: "sum",
          costs: "All vectors once more, and room for both sets until the old one goes.",
          without: "If the new model finds no more on your own questions, stay with the old one.",
          here: more(
            "The server notes which model made a vector and never compares two kinds. After a change, a file is found by its words only until it is added again.",
            "A pipeline from Build that has another model, chosen in the stage [Turning into vectors](build:vectors), gets passages and vectors of its own beside those that every question searches.",
          ),
        },
      ],
    },
  ],
  leavesOut: [
    "How a search among very many vectors stays quick: [the kinds of index](learn:indexes).",
    "How the vectors are searched, and why the words are searched too: [Searching](learn:step-meaning_search).",
    "Vectors of pictures and of whole pages as pictures: [Pictures and whole pages](/learn/advanced-rag#pictures). This site has none.",
  ],
  tryIt: {
    text: "In Indexes, open two passages whose dots lie close together on the map, and compare what they say. Then ask something under “Try a question”: first with a single word, then with a full sentence on the same subject. See how far the dot of the question moves.",
    href: "/indexes",
    label: "Go to Indexes",
  },
  build: "The model that makes the vectors, and whether it reads the name of the file or the headings before a passage, can be chosen there.",
  measured: {
    by: ["how-small", "chunk-size"],
    not: more(
      "Models have not been compared here by what they find, and neither have languages, the other two kinds of vector or training. The shares above are from texts in English, with one model.",
      NOT_YET,
    ),
  },
};
