import type { Post, Results } from "@/lib/findings/types";
import { toFinding } from "@/lib/learn/findings";
import { learnHref } from "@/lib/learn/terms";
import file from "./which-index.json";

export const post: Post = {
  slug: "which-index",
  title: "Which index should you build?",
  answer:
    "Probably no vector index, if you have fewer than about {passes_slow:count} passages. Up to there, my machine compared a question with every one of them within {slow_ms:ms}. " +
    "With many more, build a graph over compressed vectors (HNSW-PQ): among {most:count} passages, it found {enough:share} of the true nearest ten {best_times:times} as fast as comparing them all.",
  head: {
    title: "HNSW vs IVF vs PQ: which vector index?",
    description: "No vector index under about {passes_slow:count} passages: an exact scan took {slow_ms:ms}. Over {most:count}, HNSW took {graph_ms:ms} and IVF {clusters_ms:ms} to find {enough:share} of the nearest ten.",
  },
  next: [
    { href: learnHref("indexes"), label: "The kinds of vector index, and how each one searches" },
    { href: learnHref("index-hnsw"), label: "How a search follows the links of a graph (HNSW)" },
    toFinding("how-small"),
  ],
  date: "2026-12-24",
  topics: ["indexes", "speed"],
  results: file as Results,
  sections: [
    {
      id: "tested",
      title: "What I tested: {kinds:count} kinds of vector index",
      blocks: [
        {
          type: "p",
          text: "In [retrieval-augmented generation (RAG)](rag), meaning search looks for the passages whose vectors are nearest to the question's. A [vector index](vector-index) is the part of a [vector database](vector-store) that is there to make this faster. The index lab here builds {kinds:count} kinds of index in your browser. I built them all over passages from the Simple English Wikipedia, in six sizes from {fewest:count} to {most:count} passages, with the settings the lab suggests for each size. One of them is the exact scan ([Flat](flat)), which compares the question with every passage: that is what you have without an index. Another is *Your own*, which I left as the lab starts it, clusters of rounded vectors.",
        },
        {
          type: "p",
          text: "Then I asked them {questions:count} questions that people typed into Google. I noted how many of the true nearest ten an index finds, how long a question takes, how much memory the index adds and how long it takes to build.",
        },
        {
          type: "note",
          title: "The true nearest ten",
          text: "The ten passages whose vectors are most like the question's. The exact scan always finds them. An index looks in fewer places and may miss some. The share it finds is its [*recall*](recall).",
        },
        {
          type: "p",
          text: "As suggested, the indexes do not find the same share, and then it is not fair to compare their times. So I also turned up the setting that each of them searches by until it found {enough:share}, and took its time there.",
        },
      ],
    },
    {
      id: "result",
      title: "What came out: over many passages, the graphs (HNSW) were fastest",
      blocks: [
        {
          type: "p",
          text: "How many passages you have matters first. The time of the exact scan grows with them: {few_ms:ms} for {few:count}, {slow_ms:ms} for about {passes_slow:count}, {most_ms:ms} for {most:count}.",
        },
        { type: "sweep", of: "sizes", about: "Graph + compressed", caption: "The time each needs to find {enough:share}. With few passages all of them are fast. The more there are, the further the two graphs get ahead." },
        {
          type: "p",
          text: "Over {most:count} passages, *{best}* ({best_term}) was the fastest: {best_ms:ms}, or {best_times:times} as fast as the exact scan. The plain *Graph* ([HNSW](hnsw)) needed {graph_ms:ms}, about twice as long. Both follow links from passage to passage. The plain one compared a question with {graph_compared:count} passages on average. The other does so with shortened vectors ([product quantization, PQ](pq)), and checks only the best again with the whole ones.",
        },
        { type: "table", of: "sizes", caption: "The fastest of all {kinds:count} at each size. Where times are less than a tenth of a millisecond apart, I call them equal and name the one that finds more." },
        {
          type: "p",
          text: "*Clusters* ([IVF](ivf)) sorts the passages into cells and searches the nearest few. It gained little: to find {enough:share} it had to open so many cells that it was only {clusters_times:times} as fast as the exact scan. *Rounded* ([scalar quantization, SQ](sq)) gained nothing at all here.",
        },
        { type: "sweep", of: "curve", about: "Graph", caption: "Further left is faster, further up finds more. Compressed takes about the same time whatever it finds. Clusters pays for every point." },
        {
          type: "p",
          text: "A graph is paid for while it is built. The plain one took {graph_build:s}, and the one over compressed vectors {best_build:s}. *Signatures* ([LSH](lsh)) was built in {signatures_build:s} and was still {signatures_times:times} as fast as the exact scan. Memory hardly counts: the two graphs add {graph_bytes:bytes} and {best_bytes:bytes} to vectors of {vectors_bytes:bytes}.",
        },
        { type: "table", of: "all", caption: "*Found* is the share with the settings the lab suggests. With those, every one of them still reads the whole vectors, so none saves memory. Trees adds by far the most, and is about as fast as Clusters." },
        {
          type: "p",
          text: "With the suggested settings, only {kinds_enough:count} of the indexes found {enough:share} of the nearest among {most:count} passages. That has to do with the questions. Over {asked:count} passages, Clusters found {asked_passages:share} when I asked with other passages from the same collection, and {asked_typed:share} when I asked with the typed questions.",
        },
      ],
    },
    {
      id: "means",
      title: "What I think it means",
      blocks: [
        {
          type: "p",
          text: "An index saves comparisons, and adds work of its own. Among a few thousand passages there is little to save. Among many, a graph saves the most, because it walks to the place where the near passages are and stops there.",
        },
        {
          type: "p",
          text: "Clusters has to guess which cells hold the near passages. I think a typed question makes that harder: it is short, it is not written like a passage, and its nearest ten lie scattered over more cells.",
        },
        {
          type: "p",
          text: "Compressed and Signatures still read something of every passage, only far less of it. So they are several times as fast as the exact scan, but their time still grows with the library.",
        },
      ],
    },
    {
      id: "do",
      title: "What I would do",
      blocks: [
        {
          type: "list",
          items: [
            "Up to about {passes_slow:count} passages: no index. The exact scan misses nothing, and a new passage can be found at once. That it may take {slow_ms:ms} is a line I drew myself.",
            "With more passages, but few people asking: still no index. Even {most_ms:ms} is a wait that one person hardly notices.",
            "With many people asking at once: *{best}*. Over {most:count} passages, my exact scan would get through about {most_a_second:count} questions a second on one processor.",
            "If you want fewer settings to get right: the plain graph. It is the second fastest here, is built sooner and adds less memory.",
            "If your passages change so often that you keep building anew: Signatures.",
            "Whichever you build, turn up its search setting ([efSearch](efSearch) in HNSW, [nprobe](nprobe) in IVF) until it finds enough for questions that people really typed.",
          ],
        },
      ],
    },
    {
      id: "wrong",
      title: "Where this could be wrong",
      blocks: [
        {
          type: "list",
          items: [
            "This is JavaScript, one comparison after another. A library like FAISS compares many numbers in one step. I expect that to help the exact scan and Rounded the most, so an index would pay later than it does here.",
            "It is one embedding model, with {dim:count} numbers in a vector, and one kind of text.",
            "With {questions:count} questions, a share here can be off by {margin:plain} points either way. I also turned the settings up on these same questions, so on others they may find a little less.",
            "It is one machine, with other programs on it. I took all {times:count} times while at most {quiet:share} of its processors were busy. With nothing else running they would probably be a little shorter.",
            "I counted the nearest passages, not right answers. An index that misses one of the ten may still bring the passage you need.",
          ],
        },
      ],
    },
    {
      id: "try",
      title: "Try it yourself",
      blocks: [
        {
          type: "try",
          text: "Open the Indexes room with your own files and build two or three kinds. The exact scan is always there. Under *Compare them*, choose *Your past questions* and press *Benchmark*. If none is clearly faster and still finds nearly all of the nearest passages, you do not need one.",
          href: "/indexes",
          label: "Open the Indexes room",
        },
      ],
    },
  ],
};
