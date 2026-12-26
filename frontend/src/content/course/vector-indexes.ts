import type { WrittenChapter } from "@/lib/learn/course";
import { more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "vector-indexes",
  line: "A search by meaning looks for the vectors nearest to that of the question. With a few thousand it can compare them all. With millions it needs an index, which compares fewer and in return misses some.",
  head: {
    title: "Vector indexes compared: HNSW, IVF, PQ",
    description: "How 14 kinds of vector index search, what each one misses and what it costs a RAG search. With speed, memory and build time over 100,000 passages.",
  },
  about: "vector-index",
  sections: [
    {
      id: "exact",
      title: "Compare with all: exact search",
      blocks: [
        {
          type: "p",
          text: "The plainest way to find the nearest vectors is to compare the question with every one of them. Nothing is missed, nothing has to be built, and a new passage can be found at once.",
        },
        {
          type: "p",
          text: "How long that takes grows with the passages. [In an experiment on this site](/findings/which-index), run in the code of its index lab, it was {which-index/few_ms:ms} for {which-index/few:count} passages, {which-index/slow_ms:ms} for about {which-index/passes_slow:count} and {which-index/most_ms:ms} for {which-index/most:count}. The server multiplies many numbers in one step and is quicker: in a test in December 2026, three thousand passages took it {server/scan_3000_ms:ms}. The whole search took {server/search_from_ms:plain} to {server/search_to_ms:ms}, and nearly all of that went into the vector of the question.",
        },
        { type: "step", id: "store" },
        {
          type: "sum",
          costs: "Time that grows with the library: ten times the passages, ten times the comparisons.",
          without: "Look for an index when comparing takes longer than people want to wait, or when very many ask at once.",
          here: more(
            "The hosted site compares the question with every passage that you may read. A server of your own can keep its vectors in ChromaDB or FAISS.",
            "In [Build](/build) there is no index to choose: a pipeline compares the question with every passage that it searches.",
          ),
        },
      ],
    },
    {
      id: "indexes",
      title: "The kinds and their settings: HNSW, IVF, PQ",
      blocks: [
        {
          type: "p",
          text: "An index saves work in one of three ways, or in several at once. It searches only a part of the vectors, it follows links from one to the next, or it keeps less of each. What it saves, it pays for with vectors that it misses.",
        },
        {
          type: "table",
          title: "What it takes to find nearly all of the nearest",
          head: ["Index", "Time a question", "Added memory", "Time to build"],
          rows: [
            ["Exact scan (Flat)", "{which-index/most_ms:ms}", "none", "none"],
            ["Graph (HNSW)", "{which-index/graph_ms:ms}", "{which-index/graph_bytes:bytes}", "{which-index/graph_build:s}"],
            ["Graph + compressed (HNSW-PQ)", "{which-index/best_ms:ms}", "{which-index/best_bytes:bytes}", "{which-index/best_build:s}"],
            ["Clusters (IVF)", "{which-index/clusters_ms:ms}", "{which-index/clusters_bytes:bytes}", "{which-index/clusters_build:s}"],
            ["Compressed (PQ)", "{which-index/codes_ms:ms}", "{which-index/codes_bytes:bytes}", "{which-index/codes_build:s}"],
            ["Signatures (LSH)", "{which-index/signatures_ms:ms}", "{which-index/signatures_bytes:bytes}", "{which-index/signatures_build:s}"],
            ["Rounded (SQ)", "{which-index/rounded_ms:ms}", "{which-index/rounded_bytes:bytes}", "{which-index/rounded_build:s}"],
          ],
          caption: "From the finding *Which index should you build?*, over {which-index/most:count} passages. Each was set so that it found at least {which-index/enough:share} of the true nearest ten. The vectors themselves take {which-index/vectors_bytes:bytes}. With the settings that the lab suggests, every index still reads them.",
        },
        {
          type: "note",
          title: "Two meanings of “recall”",
          text: "In this chapter it is the share of the true nearest vectors that an index found. In a test of a whole search it is the share of the right passages. An index can find every nearest vector, and the passages still do not answer the question.",
        },
        { type: "kinds" },
        {
          type: "sum",
          costs: "Time to build, most of all for the graphs, and memory for links, centers or codes. And misses, whose number you choose with a setting.",
          without: "Up to about {which-index/passes_slow:count} passages, comparing them all took no more than {which-index/slow_ms:ms} in the experiment. There an index has little to save.",
          here: "Everyone can build all {which-index/kinds:count} kinds over their own passages in Indexes, and measure them. They run in your browser, and no answer is found through them.",
        },
      ],
    },
    {
      id: "very-many",
      title: "Very many vectors: ScaNN and DiskANN",
      blocks: [
        {
          type: "p",
          text: "From many millions of vectors on, there is too much to read even in short form, and too much to hold in memory. [The guide of FAISS](https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index) puts the kinds above together for such sizes: cells whose centers are found with a graph, and codes inside them. Three other ideas come up often:",
        },
        {
          type: "ways",
          ways: [
            { name: "Codes exact where it matters", term: "ScaNN", text: "Short codes again, but learned so that they are [most exact for the vectors nearest to a question](https://arxiv.org/abs/1908.10396). There a wrong score would do harm, and far away it would not." },
            { name: "A graph on a disk", term: "DiskANN", text: "[The links and the vectors lie on a disk](https://github.com/microsoft/DiskANN) and are read as the search comes past them. So there can be more of them than memory would hold." },
            { name: "One bit a number, with a bound", term: "RaBitQ", text: "Keeps one bit of each number, and [proves how far off a score can be](https://arxiv.org/abs/2405.12497). A search then knows which vectors it has to check again." },
          ],
        },
        {
          type: "sum",
          costs: "A long time to build, and somebody who looks after it.",
          without: "Leave them alone below many millions of vectors. The kinds above are simpler and do as well.",
          here: "The lab has none of the three. Nothing on this site is large enough to need them.",
        },
      ],
    },
    {
      id: "filters",
      title: "Filters and indexes: filtered vector search",
      blocks: [
        {
          type: "p",
          text: "“Look only in this file” is an easy thing to ask for and a hard one for an index. It was built over all vectors, and its cells and links know nothing of files. There are three ways out.",
        },
        {
          type: "ways",
          ways: [
            { name: "Filter afterward", term: "post-filtering", text: "The index finds its best, and what does not pass is thrown out. If one passage in a hundred passes, a list of ten is most often empty by then." },
            { name: "Filter first", term: "pre-filtering", text: "Everything that passes is compared, without the index. Nothing is missed. It is quick when few pass, and slow when nearly all do." },
            { name: "An index that knows the filter", term: "filtered vector search", text: "A graph gets more links, so that a way remains among those that pass. [Qdrant](https://qdrant.tech/articles/vector-search-filtering/), which sells such a database, works like this, and [ACORN](https://arxiv.org/abs/2403.04871) is a method from research. [pgvector](https://github.com/pgvector/pgvector) goes on searching until enough are found." },
          ],
        },
        {
          type: "sum",
          costs: "Misses, time or memory, depending on the way.",
          without: "Where few vectors pass, compare those and leave the index aside.",
          here: "The filter always comes first, and all that passes is compared. This also keeps files private. What a filter does to the indexes of the lab has not been measured.",
        },
      ],
    },
    {
      id: "build-or-buy",
      title: "Build, buy or extend",
      blocks: [
        { type: "p", text: "The vectors have to live somewhere. What suits you depends less on the index than on what you run already." },
        {
          type: "ways",
          ways: [
            { name: "A library in your program", text: "Such as FAISS. Nothing else has to run. Saving to a disk, deleting and rights are yours to write." },
            { name: "An extension to your database", text: "Such as pgvector for Postgres. The vectors stand beside the rest of your data, under the same rights and in the same backup." },
            { name: "A database for vectors", text: "A server of its own, with filters, words and meaning in one search and a graph that is looked after for you. It is one more thing to run and to keep in step with your files." },
            { name: "A service", text: "Somebody else runs it. Your passages and your questions go there." },
          ],
        },
        {
          type: "p",
          text: "Begin with the database you have, or with a library. A few thousand passages are compared in an instant wherever they are, and moving later means copying vectors, not making them anew.",
        },
      ],
    },
    {
      id: "products",
      title: "The products side by side",
      blocks: [
        {
          type: "table",
          of: "words",
          title: "What the makers’ own pages say",
          head: ["Product", "What it is", "Indexes", "Words and meaning together", "Filters"],
          rows: [
            ["[pgvector](https://github.com/pgvector/pgvector)", "Extension to Postgres", "Exact, HNSW, IVFFlat. An index takes up to 2,000 numbers a vector, or 4,000 at half precision", "With the text search of Postgres. The merge is yours to write", "SQL. With HNSW, a search goes on until enough are found"],
            ["[FAISS](https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index)", "Library", "Flat, IVF, HNSW, PQ, OPQ, and mixtures of these", "No", "Not said"],
            ["[Chroma](https://docs.trychroma.com/docs/overview/introduction)", "Library or service", "Not said", "Vectors, sparse vectors and full text", "By metadata"],
            ["[Qdrant](https://qdrant.tech/documentation/concepts/hybrid-queries/)", "Server or service", "HNSW", "Merged by place (constant 2, places from 0) or by score, with weights", "The graph knows them. Where few match, those are compared exactly"],
            ["[Weaviate](https://docs.weaviate.io/weaviate/concepts/search/hybrid-search)", "Server or service", "Not said", "Merged by score, or by place if you ask for it. Meaning gets 0.75 of the weight", "Not said"],
            ["[Milvus](https://milvus.io/docs/index.md)", "Server or service", "Flat, IVF, SQ, PQ, HNSW, ScaNN, sparse", "BM25 as an index of sparse vectors", "Not said"],
            ["[Pinecone](https://docs.pinecone.io/guides/search/hybrid-search)", "Service only", "Not said", "One index for both, merged by place", "Filters first, then ranks"],
            ["[Elasticsearch](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)", "Server or service", "Not said", "Merged by place (constant 60, places from 1)", "Not said"],
            ["[LanceDB](https://docs.lancedb.com/search/hybrid-search)", "Library or service", "Not said", "Merged by place, unless told otherwise", "Before the search, unless told otherwise"],
            ["[Vespa](https://docs.vespa.ai/en/learn/overview.html)", "Server or service", "Not said", "Any mix of conditions, then a second ranking", "Part of the query"],
          ],
          caption: "Read on the pages linked in the table, on 25 December 2026. “Not said” means that this one page does not say it, and not that the product cannot do it. Prices were not compared.",
        },
        {
          type: "p",
          text: "This is no ranking. No neutral measurement of these products was found, and settings and prices change. What the merge does by default differs more than the names suggest: see [Both, merged](/learn/search#both). OpenSearch belongs here as well, but its page could not be read on that day.",
        },
      ],
    },
    {
      id: "size",
      title: "Size and cost",
      blocks: [
        {
          type: "p",
          text: "How much memory vectors take can be worked out before there are any: numbers in a vector, times bytes for a number, times vectors.",
        },
        {
          type: "table",
          of: "sums",
          title: "What a million vectors of 384 numbers take",
          head: ["What is kept", "One vector", "A million"],
          rows: [
            ["Whole, 4 bytes a number", "1,536 bytes", "1.5 GB"],
            ["Rounded to 8 bits a number", "384 bytes", "0.4 GB"],
            ["One bit a number", "48 bytes", "0.05 GB"],
            ["Beside them, the links of a graph", "about 140 bytes", "about 0.14 GB"],
          ],
          caption: "Worked out and not measured. The links are those of a graph with an M of 16. A model with twice as many numbers doubles the first three lines and leaves the last as it is.",
        },
        {
          type: "p",
          text: "An index that is searched in memory needs a machine with that much memory, day and night. For a few thousand passages it comes to a few megabytes, and nobody will notice.",
        },
      ],
    },
  ],
  leavesOut: [
    "Where the vectors come from, and how small they can be made: [Texts as numbers](learn:step-embed).",
    "What the nearest passages are good for, and why the words are searched as well: [Searching](learn:step-meaning_search).",
    "How a library is divided among several machines: [More people, more files](/learn/production-rag#more).",
  ],
  tryIt: { experiments: ["first-index", "one-setting", "two-indexes"] },
  measured: {
    by: ["which-index", "how-small"],
    not: "Filters, ScaNN, DiskANN and the products have not been measured here. The times are from code that runs in a browser, on one machine and with one model. A library like FAISS compares many numbers in one step, so with it an index may pay later.",
  },
};
