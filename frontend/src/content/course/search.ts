import type { WrittenChapter } from "@/lib/learn/course";
import { either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "search",
  line: "Word search (BM25) and meaning search (vectors) each miss things the other finds.",
  able: "tell why a search missed a passage, and choose how many passages to send.",
  head: {
    title: "BM25, vector and hybrid search explained",
    description: "How RAG finds the right passages: keyword search (BM25), vector search, hybrid search with rank fusion (RRF), metadata filters, top k and similarity thresholds.",
  },
  about: "hybrid-search",
  sections: [
    {
      id: "words",
      title: "By words: keyword search (BM25)",
      blocks: [
        {
          type: "p",
          text: "Word search counts matching words. It is best with names, numbers and exact terms, and you can see why something matched.",
        },
        { type: "step", id: "word_search" },
        {
          type: "p",
          text: "BM25 has two settings. *k1* sets how soon repeating a word stops counting. At {bm25/k1:plain}, a word that is in a passage twice counts {bm25/twice:times} as much as one that is there once, ten times counts {bm25/ten_times:times} as much, and it never gets past {bm25/at_most:times}. *b* marks long passages down, at 0 not at all, at 1 in full.",
        },
        {
          type: "p",
          text: "Which endings get cut ([stemming](learn:stemming)) and which words are skipped ([stop words](learn:stop-words)) both depend on the language. Chinese and Japanese have no spaces, so a program has to find the words first (*segmentation*).",
        },
        { type: "note", title: "What it cannot see", text: "To word search *car* and *automobile* are unrelated. Ask in other words than the file uses and you get nothing, or the wrong thing." },
        {
          type: "sum",
          costs: "Word search costs almost nothing, since it needs a list of words for each passage and no model.",
          without: "Leave it out where questions and files are in different languages, since they share no words.",
          here: either("This site always runs it, with k1 at {bm25/k1:plain} and b at {bm25/b:plain}. By default, endings and common words are those of English, and there is no segmentation.", "This site always runs it, with k1 at {bm25/k1:plain}, b at {bm25/b:plain}, English endings and stop words, and no segmentation. [Searching](build:searching) in Build can change both numbers, or search “By words” or “By meaning” alone."),
        },
      ],
    },
    {
      id: "meaning",
      title: "By meaning: vector search",
      blocks: [
        {
          type: "p",
          text: "Meaning search turns the question into a [vector](learn:vector) too, and returns the passages whose vectors are closest.",
        },
        { type: "example", question: "food", citation: 1, text: "From [the example on the home page](/#example). Meaning search put this passage {example/food/meaning}. In word search’s ten it is {example/food/words}, since it speaks of rations and preserved meats and never of food." },
        { type: "step", id: "question_vector" },
        { type: "step", id: "meaning_search" },
        {
          type: "p",
          text: "It struggles when one word or digit matters. Two part numbers a digit apart can get nearly the same vector, and so can “is allowed” and “is not allowed”. For exact matches, use words.",
        },
        {
          type: "sum",
          costs: "Meaning search needs one vector per passage, made once, and one per question. Comparing them is quick, and the finding on [when an index pays off](/findings/which-index) has the numbers.",
          without: "Leave it out if people only ever look up codes, names and numbers.",
        },
      ],
    },
    {
      id: "both",
      title: "Both, merged: hybrid search",
      blocks: [
        {
          type: "p",
          text: "You cannot know beforehand which search will do better, so you run both and merge the lists. That is *hybrid search*.",
        },
        { type: "example", question: "voyager", citation: 2, text: "From [the example on the home page](/#example). This passage came {example/voyager/words} in word search and {example/voyager/meaning} in meaning search. It was on both lists, so the merge put it {example/voyager/merged}." },
        { type: "step", id: "merge" },
        { type: "p", text: either(
          "There are two ways to merge. This site does the first.",
          "There are two ways to merge. The site does the first, and a pipeline from Build can do the second.",
        ) },
        {
          type: "ways",
          ways: [
            { name: "Merge by place", term: "reciprocal rank fusion (RRF)", text: "Only ranks count. There is one constant to set, and [the paper that introduced it](http://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf) calls the choice of 60 “not critical”.", costs: "The scores are thrown away, so a first place that won by far counts like one that barely won." },
            { name: "Merge by score", term: "weighted score fusion", text: "Both scores are brought to one scale and added, each with a weight. [One study](https://arxiv.org/abs/2210.11934) found this better than RRF, given a small set of questions to set the weight with.", costs: "Test questions, and a new weight when the files or the model change." },
          ],
        },
        {
          type: "table",
          title: "How often the answer was in the first three passages",
          head: ["Files", "Words", "Meaning", "Merged"],
          rows: [
            ["Wikipedia articles", "{rank-fusion/wikipedia_recall_at_3_words:share}", "{rank-fusion/wikipedia_recall_at_3_meaning:share}", "{rank-fusion/wikipedia_recall_at_3_merged:share}"],
            ["Research papers", "{rank-fusion/papers_recall_at_3_words:share}", "{rank-fusion/papers_recall_at_3_meaning:share}", "{rank-fusion/papers_recall_at_3_merged:share}"],
            ["Research abstracts", "{rank-fusion/claims_recall_at_3_words:share}", "{rank-fusion/claims_recall_at_3_meaning:share}", "{rank-fusion/claims_recall_at_3_merged:share}"],
          ],
          caption: "From the finding *Is reciprocal rank fusion actually useful?* Neither single search is ahead everywhere, and the merge keeps up with the better one.",
        },
        {
          type: "p",
          text: "Merging has a cost. A passage found by only one search drops behind all those both found, even if it came first there. On Wikipedia the answer was first for {rank-fusion/wikipedia_recall_at_1_merged:share} of questions after merging, against {rank-fusion/wikipedia_recall_at_1_words:share} with word search alone.",
        },
        {
          type: "note",
          title: "The constant differs between tools",
          text: either(
            "Tools do not agree on the constant. The paper, [Elasticsearch](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion) and this site take 60 and count places from 1. [Qdrant](https://qdrant.tech/documentation/concepts/hybrid-queries/) takes 2 and counts from 0. There, first in one list beats fifth in both. Set the constant yourself when you change tools.",
            "Tools do not agree on the constant. The paper and [Elasticsearch](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion) take 60 and count places from 1, and so does this site while you choose nothing else. [Qdrant](https://qdrant.tech/documentation/concepts/hybrid-queries/) takes 2 and counts from 0. There, first in one list beats fifth in both. Set the constant yourself when you change tools.",
          ),
        },
        {
          type: "sum",
          without: "Use one search alone if a test with your own questions shows it clearly ahead, or if only the very first passage counts.",
        },
      ],
    },
    {
      id: "filters",
      title: "Only some files: metadata filters",
      blocks: [
        {
          type: "p",
          text: "Often you know where to look, say in one contract or last year’s minutes. A *metadata filter* limits the search to certain files, dates, kinds or languages.",
        },
        { type: "step", id: "question" },
        {
          type: "p",
          text: "It matters when the filter is applied. If the search runs first and the filter throws out what does not belong, too few passages may be left, or none. If the filter comes first, every passage that is left has to be compared, which an [index](learn:indexes) is not made for.",
        },
        {
          type: "p",
          text: "A filter can also come from the question. A model reads “the minutes from 2024” and sets the date (*self-query*). That costs a call to the chat model, and a filter that was guessed wrongly hides the right passage without a word.",
        },
        { type: "note", title: "Keeping files private", text: "The same filter keeps files private. Here it runs first, so a passage you may not read is never searched and does not even count towards how rare a word is." },
        {
          type: "sum",
          costs: "Filtering costs nothing in a small library, but somebody has to note the facts when a file is added.",
          without: "Leave it off when you do not know where the answer is. A filter that is too narrow is worse than none.",
          here: either("When you ask, you can choose the file to look in. No other filter is set, and none is taken from the question.", "When you ask, you can choose the file to look in. No other filter is set, and none is taken from the question. In Build, the stage [Searching](build:searching) can keep a pipeline to some files, some kinds of file, files added after a certain day, or passages that name a certain year. With “By rules” in the stage [The question](build:question), a question that names a file is searched for in that file alone."),
        },
      ],
    },
    {
      id: "how-many",
      title: "How many to send: top k",
      blocks: [
        {
          type: "p",
          text: "The model only gets the top of the list. More passages catch the answer more often, and add more noise.",
        },
        { type: "step", id: "sent_on" },
        {
          type: "table",
          title: "How often the answer was among the passages sent",
          head: ["Passages sent", "Wikipedia articles", "Research papers"],
          rows: [
            ["1", "{how-many-passages/wikipedia_answered_with_1_size_500:share}", "{how-many-passages/papers_answered_with_1_size_500:share}"],
            [either(
              "3, the number here",
              "3, as the site does it",
            ), "{how-many-passages/wikipedia_answered_with_3_size_500:share}", "{how-many-passages/papers_answered_with_3_size_500:share}"],
            ["5", "{how-many-passages/wikipedia_answered_with_5_size_500:share}", "{how-many-passages/papers_answered_with_5_size_500:share}"],
            ["10", "{how-many-passages/wikipedia_answered_with_10_size_500:share}", "{how-many-passages/papers_answered_with_10_size_500:share}"],
            ["20", "{how-many-passages/wikipedia_answered_with_20_size_500:share}", "{how-many-passages/papers_answered_with_20_size_500:share}"],
          ],
          caption: "From the finding *How many passages should you hand to the model?*, with passages of up to {how-many-passages/default_size:chars}.",
        },
        {
          type: "p",
          text: "The Wikipedia questions were written by people looking at the paragraph, so they share its words. The paper questions came from people who had read only the title and abstract. If your users ask like the first group, the finding says send three to five passages. If they ask like the second, send ten.",
        },
        { type: "note", title: "Asking for more changes the order", text: either(
          "Ask for more than {site/fetched:count} passages and both searches return longer lists, which can change the merged order. So compare settings by asking again, not by reading further down.",
          "Ask for more than {site/fetched:count} passages, in Ask or in Build, and both searches return longer lists, which can change the merged order. So compare settings by asking again, not by reading further down.",
        ) },
        {
          type: "sum",
          costs: "Every passage is text to read, and to pay for, with every question. On the papers, three passages came to {how-many-passages/papers_chars_with_3_size_500:chars} on average and ten to {how-many-passages/papers_chars_with_10_size_500:count}.",
          without: "A limit in characters is fairer than a count when passages differ in size.",
        },
      ],
    },
    {
      id: "nothing-fits",
      title: "When nothing fits: a similarity threshold",
      blocks: [
        {
          type: "p",
          text: "Word search can come up empty. Meaning search never does. Ask your lease about the weather and you get the three lease passages closest to it.",
        },
        {
          type: "p",
          text: "A *similarity threshold* drops weak matches, and if nothing is left you can say “not in your files” without calling the model. You have to find the number by trying. Some models give higher scores than others, so a threshold from someone else’s guide means nothing for yours.",
        },
        {
          type: "list",
          numbered: true,
          items: [
            "Take some questions that your files answer, and some that they do not.",
            "Note the similarity of the best passage for each.",
            "Set the threshold between the two groups. If they overlap, a threshold alone will not tell them apart.",
          ],
        },
        {
          type: "sum",
          costs: "A threshold costs nothing to run, but set too high it hides right passages.",
          without: "Leave it off until you have tried it on your own questions.",
          here: either("Here no threshold is set. The instructions ask the chat model to say when the answer is not in the list.", "This site sets no threshold. The instructions ask the model to say when the answer is not there. Build’s [What is sent](build:sent) has “Nothing below a limit”, and if no passage reaches your limit, the model is not asked."),
        },
      ],
    },
  ],
  leavesOut: [
    "How a vector comes about: [Turn into vectors](learn:step-embed).",
    "How a search among very many vectors stays quick: [The kinds of index](learn:indexes).",
    "What can be done to the question before it is searched for: [Restate a follow-up](learn:step-restated) and [Reword the question](learn:step-reworded).",
    "How the best passages are sorted once more: [Second reading](learn:step-second_reading).",
  ],
  tryIt: either(
    { experiments: ["two-wordings"] },
    {
      experiments: ["two-wordings"],
      text: "Then try each search alone. In Build, under “Searching”, choose “By words”, type the second wording and press “Compare” to see it beside what the site finds. Do the same with “By meaning”.",
      href: stageHref("searching"),
      label: "Go to Build",
    },
  ),
  build: "How the lists are merged, how many passages are sent, and which files are searched can be chosen there, and tried on your own files before you save it.",
  measured: {
    by: ["rank-fusion", "how-many-passages"],
    not: "Filters, thresholds, merging by score and whether more passages make answers better have not been measured here. All of the shares above are from texts in English, with one embedding model.",
  },
};
