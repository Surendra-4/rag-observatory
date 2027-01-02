import type { WrittenChapter } from "@/lib/learn/course";
import { either, more } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "vector-indexes",
  line: "With a few thousand passages you can compare the question with every one. With millions you need an index, which skips most of them and misses a few.",
  able: "decide whether you need a vector index at all, and say what HNSW, IVF and PQ give up to be quick.",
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
          text: "The simplest way is to compare the question with every vector. Nothing gets missed or has to be built, and new passages can be found straight away.",
        },
        {
          type: "p",
          text: "Time grows with the number of passages. In [an experiment on this site](/findings/which-index), run in the code of its index lab, it was {which-index/few_ms:ms} for {which-index/few:count} passages, {which-index/slow_ms:ms} for about {which-index/passes_slow:count} and {which-index/most_ms:ms} for {which-index/most:count}. The server is quicker. It got through three thousand passages in {server/scan_3000_ms:ms} in a test in December 2026. A whole search took {server/search_from_ms:plain} to {server/search_to_ms:ms}, nearly all of it spent making the question’s vector.",
        },
        { type: "step", id: "store" },
        {
          type: "sum",
          without: "Look for an index when comparing takes longer than people want to wait, or when very many ask at once.",
          here: either("The hosted site compares the question with every passage you may read. Your own server can keep the vectors in ChromaDB or FAISS.", "The hosted site compares the question with every passage you may read. Your own server can keep the vectors in ChromaDB or FAISS. In [Build](/build) there is no index to choose, since a pipeline compares the question with every passage that it searches."),
        },
      ],
    },
    {
      id: "indexes",
      title: "The kinds and their settings: HNSW, IVF, PQ",
      blocks: [
        {
          type: "p",
          text: "An index saves work by searching only some of the vectors, by following links between them or by keeping less of each, and some do more than one. Either way, some matches get missed.",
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
          caption: "From the finding *Which index should you build?*, over {which-index/most:count} passages. Each index was set to find at least {which-index/enough:share} of the true nearest ten. The vectors themselves take {which-index/vectors_bytes:bytes}, and with the lab’s suggested settings every index still reads them.",
        },
        {
          type: "note",
          title: "Two meanings of “recall”",
          text: "Recall here means the share of the true nearest vectors an index found. For a whole search it means the share of right passages. An index can find every nearest vector and the answer can still be missing.",
        },
        { type: "kinds" },
        {
          type: "sum",
          without: "Up to about {which-index/passes_slow:count} passages, comparing every one took no more than {which-index/slow_ms:ms} in the experiment, so an index has little to save.",
          here: "You can build all {which-index/kinds:count} kinds over your own passages in Indexes and measure them. They run in your browser, and answers never use them.",
        },
      ],
    },
    {
      id: "very-many",
      title: "Very many vectors: ScaNN and DiskANN",
      blocks: [
        {
          type: "p",
          text: "From many millions of vectors on, even compressed they are too much to scan or keep in memory. For that size [the FAISS guide](https://github.com/facebookresearch/faiss/wiki/Guidelines-to-choose-an-index) combines the kinds above, with codes inside cells whose centres are found through a graph. Three other ideas come up often:",
        },
        {
          type: "ways",
          ways: [
            { name: "Codes exact where it matters", term: "ScaNN", text: "Short codes trained to be [most accurate for the closest vectors](https://arxiv.org/abs/1908.10396), where a wrong score matters." },
            { name: "A graph on a disk", term: "DiskANN", text: "Graph and vectors are [kept on disk](https://github.com/microsoft/DiskANN) and read as the search reaches them, so they can be larger than memory." },
            { name: "One bit a number, with a bound", term: "RaBitQ", text: "One bit per number, with [a proven bound on the error](https://arxiv.org/abs/2405.12497), so a search knows which vectors to check again." },
          ],
        },
        {
          type: "sum",
          costs: "Indexes like these take long to build and need someone to run them.",
          without: "Leave them alone below many millions of vectors. The kinds above are simpler and do as well.",
          here: "The lab has none of these three. Nothing on this site is large enough to need them.",
        },
      ],
    },
    {
      id: "filters",
      title: "Filters and indexes: filtered vector search",
      blocks: [
        {
          type: "p",
          text: "“Only search this file” is easy to ask for and hard for an index, whose cells and links were built without looking at files. There are three ways round it:",
        },
        {
          type: "ways",
          ways: [
            { name: "Filter afterwards", term: "post-filtering", text: "Search first, then drop what fails the filter. If only one passage in a hundred passes, a top ten is usually empty." },
            { name: "Filter first", term: "pre-filtering", text: "Compare everything that passes and skip the index. Nothing is missed. It is fast when few pass and slow when nearly all do." },
            { name: "An index that knows the filter", term: "filtered vector search", text: "Give the graph extra links so there is still a path through the vectors that pass. [Qdrant](https://qdrant.tech/articles/vector-search-filtering/), a vector database, does this, and [ACORN](https://arxiv.org/abs/2403.04871) is a research method for it. [pgvector](https://github.com/pgvector/pgvector) keeps searching until it has enough." },
          ],
        },
        {
          type: "sum",
          without: "Where few vectors pass, compare those and leave the index aside.",
          here: "Here the filter always comes first, and all that passes is compared. This also keeps files private.",
        },
      ],
    },
    {
      id: "build-or-buy",
      title: "Build, buy or extend",
      blocks: [
        { type: "p", text: "Where to keep vectors depends more on what you already run than on the index." },
        {
          type: "ways",
          ways: [
            { name: "A library in your program", text: "FAISS, for instance. No server to run, but saving, deleting and permissions are up to you." },
            { name: "An extension to your database", text: "With pgvector in Postgres, the vectors sit next to your data, with the same permissions and backups." },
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
          text: "This is not a ranking. No neutral measurement of these products was found, and settings and prices change. Their default ways of merging differ more than the names suggest (see [Both, merged](/learn/search#both)). OpenSearch belongs here too, but its page could not be read that day.",
        },
      ],
    },
    {
      id: "size",
      title: "Size and cost",
      blocks: [
        {
          type: "p",
          text: "You can work out the memory in advance, as numbers per vector times bytes per number times the number of vectors.",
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
          text: "An in-memory index needs that much RAM all the time. For a few thousand passages it is a few megabytes.",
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
    not: "Filters, ScaNN, DiskANN and the products have not been measured here. The times come from browser code on one machine and one model. A library like FAISS compares faster, so with it an index pays off only at a larger size.",
  },
};
