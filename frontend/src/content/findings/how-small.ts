import type { Post, Results } from "@/lib/findings/types";
import { toFinding } from "@/lib/learn/findings";
import { learnHref } from "@/lib/learn/terms";
import file from "./how-small.json";

export const post: Post = {
  slug: "how-small",
  title: "How small can a vector get before search suffers?",
  answer:
    "To less than a fifth of its size, with its numbers rounded (scalar quantization). Kept in {smallest_alone_bytes:count} bytes instead of {whole_bytes:count}, my vectors (embeddings) still found {smallest_alone:share} of the true nearest ten passages. " +
    "If the best {checked:count} are then checked again against the whole vectors, {smallest_checked_bytes:count} bytes are enough, and find {smallest_checked:share}.",
  head: {
    title: "Embedding quantization (SQ, PQ) vs PCA",
    description: "Rounded to 8 bits a number, a quarter of the size, my embeddings found {rounded_8:share} of the true nearest ten. PCA at the same size found {fewer:share}. Also PQ, OPQ and LSH.",
  },
  next: [
    { href: learnHref("index-sq"), label: "How the numbers of a vector are rounded (scalar quantization, SQ)" },
    { href: learnHref("index-pq"), label: "How a vector becomes a short code (product quantization, PQ)" },
    toFinding("which-index"),
  ],
  date: "2026-12-24",
  topics: ["vectors", "memory", "indexes"],
  results: file as Results,
  chart: { at: "smallest_alone_bytes" },
  sections: [
    {
      id: "tested",
      title: "What I tested: quantization and PCA",
      blocks: [
        {
          type: "p",
          text: "In [retrieval-augmented generation (RAG)](rag), meaning search compares the question's vector with those of the passages. On this site a passage's vector (its [embedding](embedding)) is {numbers:count} numbers of {whole_bits:count} bits each: {whole_bytes:count} bytes. My {passages:count} passages take {library_bytes:bytes} that way. The index lab here has five ways to keep less ([quantization](quantization), and for the last one fewer dimensions):",
        },
        {
          type: "list",
          items: [
            "*Rounded* ([scalar quantization, SQ](sq)): every number, rounded to 8, 6 or 4 bits.",
            "*Compressed* ([product quantization, PQ](pq)): the vector is cut into parts, and one byte names the typical part that is nearest to each.",
            "*Rotated + compressed* ([optimized product quantization, OPQ](opq)): the same, after turning the vectors so that every part carries about as much.",
            "*Signatures* ([locality-sensitive hashing, LSH](lsh)): for each of many random planes, one bit for the side on which the vector lies.",
            "*Fewer numbers* ([principal component analysis, PCA](pca)): only the directions in which the vectors differ most.",
          ],
        },
        {
          type: "p",
          text: "The passages come from {papers:count} research papers of QASPER, a public data set, and the {questions:count} questions from people who had read only a paper's title and abstract. For each question I found the true nearest ten with the whole vectors. Then I scored every passage by its short form and counted how many of the ten came back ([recall@10](recall)). Below {enough:share}, I say that search suffers.",
        },
        { type: "p", text: "I did this with the short forms alone, and again with their best {checked:count} checked against the whole vectors (rescoring)." },
      ],
    },
    {
      id: "result",
      title: "What came out: rounding costs least, dropping numbers most",
      blocks: [
        { type: "sweep", of: "alone", caption: "Rounding loses little down to a quarter of the size. Dropping numbers loses from the start. The dashed line is the whole vector." },
        {
          type: "p",
          text: "Rounding costs least. At 8 bits a number, a quarter of the size, the vectors found {rounded_8:share}. At {smallest_alone_kept} it was {smallest_alone:share}, and nothing smaller stayed above my line. At 4 bits it was {rounded_4:share}, although the nearest passage of all was never lost.",
        },
        {
          type: "p",
          text: "Dropping numbers costs most. {fewer_numbers:count} of them with all their bits take the same {rounded_8_bytes:count} bytes as all {numbers:count} rounded to 8 bits, and found only {fewer:share}.",
        },
        {
          type: "p",
          text: "Below the sizes that rounding reaches, codes are best. At {short_bytes:count} bytes, codes made after turning found {short_turned:share}, the same codes without turning {short_codes:share}, signatures {short_signatures:share} and fewer numbers {short_fewer:share}. So turning was worth {turning_gains:plain} points.",
        },
        { type: "sweep", of: "checked", about: "Rotated + compressed", caption: "With the best {checked:count} checked again, codes stay close to the top down to {smallest_checked_bytes:count} bytes." },
        {
          type: "p",
          text: "Checking again makes much shorter forms usable. Codes of {smallest_checked_bytes:count} bytes, made after turning, found {smallest_checked_unchecked:share} alone and {smallest_checked:share} with their best {checked:count} checked.",
        },
        { type: "table", of: "sizes" },
      ],
    },
    {
      id: "means",
      title: "What I think it means",
      blocks: [
        {
          type: "p",
          text: "A search needs the right order only near the top. For half of the questions, the gap between the tenth and the eleventh nearest passage is at least {gap_rounded_8:times} as wide as what rounding to 8 bits moves a score by on average, so hardly any place changes. At 4 bits that shrinks to {gap_rounded_4:times}, and the end of the list gets mixed up.",
        },
        { type: "p", text: "A rounded number still says roughly how far a vector goes in its direction. A dropped one says nothing." },
        {
          type: "p",
          text: "A short code is too rough to put the best ten in order, but good enough to bring them into the best {checked:count}. The whole vectors then only have to sort those.",
        },
        {
          type: "note",
          title: "Tables take room too",
          text: "Codes made after turning are read with tables, which take {tables_bytes:bytes} here however many passages there are. Below {rounding_smaller_below:count} passages, vectors rounded to 8 bits are smaller than codes of {smallest_checked_bytes:count} bytes with their tables.",
        },
      ],
    },
    {
      id: "do",
      title: "What I would do",
      blocks: [
        {
          type: "p",
          text: "With no more passages than I had, I would keep the whole vectors: they take {library_bytes:bytes}, and any computer has that to spare. When memory gets tight, I would go in this order:",
        },
        {
          type: "list",
          numbered: true,
          items: [
            "Round to 8 bits (int8). That is a quarter of the size, and it loses {rounded_8_lost:plain} points.",
            "If that is still too much, turn and compress to {smallest_checked_bytes:count} bytes, keep the whole vectors on a disk, and check the best {checked:count} again.",
            "Leave signatures and fewer numbers out. Codes of the same length always found more. Some models are trained so that their first numbers carry the most (Matryoshka embeddings), and only for those would I drop any.",
          ],
        },
      ],
    },
    {
      id: "wrong",
      title: "Where this could be wrong",
      blocks: [
        {
          type: "p",
          text: "The size of the library matters. I dealt the same papers into smaller libraries and asked the same questions there. The shorter a form, the more it lost on its own as the library grew: codes of {smallest_checked_bytes:count} bytes found {smallest_checked_unchecked_few:share} among about {few_passages:count} passages, and {smallest_checked_unchecked:share} among all. With a million passages I would expect to need more bytes.",
        },
        { type: "table", of: "libraries" },
        {
          type: "list",
          items: [
            "This is one data set and one embedding model. Another model may spread what it knows differently over its numbers, and then the sizes would move.",
            "My {questions:count} questions are a sample. A share here is most likely within {give_or_take:plain} points of what many more such questions would give. Codes begin with parts picked at random, and the other beginnings I tried moved their shares by up to {beginnings_apart}.",
            "I measured size and not speed. A shorter form leaves less to read, but fetching the best {checked:count} whole vectors from a disk takes time again.",
            "Found means that a short form agrees with the whole vectors. Whether the passages answer the question is another matter.",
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
          text: "Build *Rounded* over your own passages in the Indexes room, and see what it finds next to the exact scan. In *Your own* you choose another way, its size, and whether the best are checked again.",
          href: "/indexes",
          label: "Open the Indexes room",
        },
      ],
    },
  ],
};
