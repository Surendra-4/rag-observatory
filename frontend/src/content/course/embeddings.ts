import type { WrittenChapter } from "@/lib/learn/course";
import { either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "embeddings",
  term: "embeddings",
  line: "Search by meaning compares *embeddings*, lists of numbers that a small model makes from text. They blur some differences, and the model you pick decides what they cost.",
  able: "say what a vector can and cannot tell you, and choose a model for your files.",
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
          text: "A model reads a text and returns a fixed-length list of numbers, a *vector*. Making one is called *embedding*. It was trained on many pairs of texts to give similar lists to texts that mean similar things, so you can compare meanings by comparing numbers.",
        },
        { type: "figure", of: "alike", caption: "A question from the example on the home page, with three of the ten passages that meaning search found for it. The number says how alike the two vectors are: 1 would be the same direction." },
        {
          type: "p",
          text: "The first passage never says *food*, yet it comes closest. The last one is about the Moon too, though on something else, and even so the scores only run from {example/alike/first:plain} to {example/alike/last:plain}. They rank passages, but cannot say whether any of them answers the question.",
        },
        { type: "step", id: "embed" },
        {
          type: "p",
          text: "One vector has to stand for the whole passage, and a digit in a part number, a *not* or a second subject can easily get lost. [A 2025 paper](https://arxiv.org/abs/2508.21038) shows a further limit. The length of the vectors caps how many sets of answers a search can tell apart, however good the model is.",
        },
        {
          type: "sum",
          costs: "Vectors take one pass of the model for every passage when a file is added, and one for every question.",
          without: "Word search is better for names, codes and numbers, and needs no vectors.",
          here: "In Indexes you can see your vectors, and a map on which similar passages lie close together.",
        },
      ],
    },
    {
      id: "choosing",
      title: "Choosing a model, and what a ranking tells",
      blocks: [
        {
          type: "p",
          text: "There are a lot of embedding models. The best-known comparison, MTEB, first tested them on [58 data sets](https://arxiv.org/abs/2210.07316) and none won everywhere. The sets are public, so [new models end up learning from them](https://huggingface.co/blog/rteb). A high rank is a reason to try a model, not proof it will work on your files.",
        },
        { type: "p", text: "Four questions narrow it down before you test:" },
        {
          type: "list",
          numbered: true,
          items: [
            "Which languages do your files and your questions have?",
            "Can it read a whole passage of the size you cut?",
            "Where does it run? On your own computer it has to be small enough. With a service, every passage and every question goes to another company.",
            "How many numbers does it give? All of them are kept for every passage.",
          ],
        },
        {
          type: "p",
          text: more(
            "Then try two or three on your own questions, changing nothing else. Mark the right passages and count how often each model finds one. Twenty questions only show big differences.",
            "[Evaluate](/evaluate) counts this for two pipelines that differ in nothing but the model.",
          ),
        },
        { type: "p", text: "Two small models for English, side by side:" },
        {
          type: "ways",
          ways: [
            { name: "MiniLM", term: "all-MiniLM-L6-v2", text: "Gives 384 numbers per passage and reads [the first 256 word pieces](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), about 1,000 characters. Made for English.", costs: "{server/minilm_1000:s} for a thousand passages, in a test on this site’s server." },
            { name: "bge-small", term: "bge-small-en-v1.5", text: "Also gives 384 numbers, but reads [about twice as far](https://huggingface.co/BAAI/bge-small-en-v1.5) into a passage. Made for English too.", costs: "{server/bge_small_1000:s} for the same passages, in the same test." },
          ],
        },
        { type: "note", title: "About that test", text: "The test was made in December 2026 while the next version of this site was planned. Both models were rounded to eight bits a number and run on one processor. It timed them and says nothing about which finds more." },
        {
          type: "sum",
          without: "To begin with, take a small model that fits your language. Change it when your own questions show that it fails.",
          here: either("This site makes its vectors with all-MiniLM-L6-v2 unless whoever runs the server chose another.", "This site uses all-MiniLM-L6-v2 unless whoever runs the server picked another. Build’s [Turning into vectors](build:vectors) offers both models above, and any other needs your own copy of the site."),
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
            "*How far it reads* (its *maximum sequence length*). Text past the limit is silently ignored. The model here reads {chunk-size/tokens_read_by_the_model:count} tokens. [On Wikipedia articles](/findings/chunk-size) that was all of a passage of {chunk-size/default_size:chars}, but only {chunk-size/wikipedia_read_by_model_size_2000:share} of the text in passages of two thousand and {chunk-size/wikipedia_read_by_model_size_3000:share} in passages of three thousand. OpenAI’s models read [up to 8,192 tokens](https://developers.openai.com/api/docs/guides/embeddings).",
            "*How far it reads* (its *maximum sequence length*). Text past the limit is silently ignored. The model that the site uses reads {chunk-size/tokens_read_by_the_model:count} tokens. [On Wikipedia articles](/findings/chunk-size) that was all of a passage of {chunk-size/default_size:chars}, but only {chunk-size/wikipedia_read_by_model_size_2000:share} of the text in passages of two thousand and {chunk-size/wikipedia_read_by_model_size_3000:share} in passages of three thousand. OpenAI’s models read [up to 8,192 tokens](https://developers.openai.com/api/docs/guides/embeddings).",
          ),
        },
        {
          type: "p",
          text: "*How many numbers.* Longer vectors can hold more, and all of it is stored and compared. Some models [put the most into the first numbers](https://arxiv.org/abs/2205.13147) (*Matryoshka embeddings*), so the rest can be cut off. Do not cut other models’ vectors (third row below).",
        },
        {
          type: "p",
          text: "*How many bits.* A number usually takes {how-small/whole_bits:count} bits. Rounded to eight (*int8*), a vector takes a quarter of the space.",
        },
        {
          type: "table",
          title: "How many of the true nearest ten passages a smaller vector still finds",
          head: ["What is kept", "Bytes", "Found"],
          rows: [
            ["All numbers, 8 bits each", "{how-small/rounded_8_bytes:count}", "{how-small/rounded_8:share}"],
            ["All numbers, 6 bits each", "{how-small/smallest_alone_bytes:count}", "{how-small/smallest_alone:share}"],
            ["A quarter of the numbers, whole", "{how-small/rounded_8_bytes:count}", "{how-small/fewer:share}"],
            ["A short code, vectors rotated first (OPQ)", "{how-small/short_bytes:count}", "{how-small/short_turned:share}"],
          ],
          caption: "From the finding *How small can a vector get before search suffers?*, with {how-small/passages:count} passages. A whole vector has {how-small/whole_bytes:count} bytes. The quarter that was kept is that of the directions in which the vectors differ most (PCA).",
        },
        {
          type: "note",
          title: "What others found",
          text: "[Hugging Face](https://huggingface.co/blog/embedding-quantization) found that 8 bits a number kept about 99% of the quality and a single bit about 96%, when the best were checked again.",
        },
        {
          type: "sum",
          costs: "Longer vectors cost memory and time per comparison. Rounding saves both and loses little, while cutting numbers off loses a lot unless the model was made for it.",
          without: "With a few thousand passages, keep the whole vectors.",
          here: either("Here answers are found with whole vectors. In Indexes you can round your own and see what that misses.", "Here answers are found with whole vectors. A pipeline from Build that makes passages of its own keeps their vectors with {site/bits_of_a_pipeline:count} bits a number. In Indexes you can round your own and see what that misses."),
        },
      ],
    },
    {
      id: "languages",
      title: "Languages, and words before the text",
      blocks: [
        {
          type: "p",
          text: "A model only knows the languages it learned from. Others still get a vector, but its numbers mean little. A *multilingual* model [puts many languages into one space](https://arxiv.org/abs/2402.03216), so with *multilingual embeddings* a question in English can find a passage in Hindi. Word search cannot do that, because the two share no words.",
        },
        {
          type: "p",
          text: "Some models expect a few words before the text, such as “query:” before a question and “passage:” before a passage, or [an instruction before the question only](https://huggingface.co/BAAI/bge-small-en-v1.5). Leave them out and the vectors change without any error, so the mistake is easy to miss.",
        },
        {
          type: "sum",
          costs: "A multilingual model is usually larger, and slower for it.",
          without: "If all your files and questions are in English, a model for English may do as well with less.",
          here: either("This site’s model was made for English. On your own server you can pick a multilingual one, and for the E5 family the words before the text are added for you.", "This site’s model was made for English. On your own server you can pick a multilingual one, and for the E5 family the words before the text are added for you. The two that Build has on the hosted site, in the stage [Turning into vectors](build:vectors), were both made for English."),
        },
      ],
    },
    {
      id: "other-kinds",
      title: "Weights for words, a vector for every word: SPLADE and ColBERT",
      blocks: [
        { type: "p", text: "There are two other kinds." },
        {
          type: "ways",
          ways: [
            { name: "One vector for the text", term: "dense embedding", text: "The kind above. Small and quick, but vague when one word matters." },
            { name: "Weights for words", term: "learned sparse embeddings, SPLADE", text: "A model [gives weights to words](https://arxiv.org/abs/2107.05720), including some the text never uses, so a passage on cars may get *vehicle*. It is searched like word search, and you can see why it matched.", costs: "A model that reads every passage, where plain word search needs none." },
            { name: "A vector for every word", term: "late interaction, ColBERT", text: "Question and passage are [embedded separately and compared word by word](https://arxiv.org/abs/2004.12832). Finer than one vector, and faster than [a second reading](learn:step-second_reading).", costs: "Many vectors for every passage." },
          ],
        },
        { type: "p", text: "There is also [a model that gives all three at once](https://arxiv.org/abs/2402.03216), so that a search can use them together." },
        {
          type: "sum",
          costs: "Both need another model or many times the memory, and a store that can hold such vectors.",
          without: "Leave both out while plain word search beside plain vectors finds what you need. The two repair much of each other’s weakness.",
          here: "This site keeps one vector for each passage and has a plain word search beside it.",
        },
      ],
    },
    {
      id: "training",
      title: "Training your own: fine-tuning",
      blocks: [
        {
          type: "p",
          text: "A model that never saw your jargon places it badly. You can train it further on pairs of a question and the passage that answers it. [In each batch the other passages serve as wrong answers](https://sbert.net/docs/sentence_transformer/loss_overview.html), so nobody has to write any.",
        },
        {
          type: "p",
          text: "The work is collecting pairs that look like real questions, and holding some back to see whether training helped. Afterwards every vector has to be made again.",
        },
        {
          type: "sum",
          costs: "Training needs pairs that somebody collects, hours on a graphics card and a model you look after from then on.",
          without: "Leave it for last. First see whether another ready model, or the word search, already finds what is missing.",
          here: "This site does not train models.",
        },
      ],
    },
    {
      id: "changing",
      title: "Changing the model: re-embedding",
      blocks: [
        {
          type: "p",
          text: "Vectors from two models cannot be compared, even at the same length. You get a number, but it means nothing, so a new model means new vectors for everything.",
        },
        { type: "p", text: "If people are searching meanwhile, [run old and new side by side](https://qdrant.tech/documentation/tutorials-operations/embedding-model-migration/):" },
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
          costs: "A change means making every vector again, and room for both sets until the old one goes.",
          without: "If the new model finds no more on your own questions, stay with the old one.",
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
    not: "Models, languages, the other two kinds of vector and training have not been measured here. The shares above are for English texts with one model.",
  },
};
