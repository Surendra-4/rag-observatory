import type { WrittenChapter } from "@/lib/learn/course";
import { NOT_YET, either, more, stageHref } from "@/lib/learn/rooms";

export const chapter: WrittenChapter = {
  slug: "search",
  line: "One search looks for the words of a question, the other for its meaning. This chapter shows what each of them finds and misses, how the two become one list, and how much of that list is sent on.",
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
          text: "The older of the two searches counts words. It is at its best with names, numbers and exact terms, such as a part number or a surname, and it can say why it found something: these words are in it.",
        },
        { type: "step", id: "word_search" },
        {
          type: "p",
          text: "BM25 has two settings. The first, k1, says how soon repeating a word stops counting. At {bm25/k1:plain}, a word that stands in a passage twice counts {bm25/twice:times} as much as one that stands there once, one that stands there ten times counts {bm25/ten_times:times} as much, and no number of repeats gets it past {bm25/at_most:times}. The second, b, says how much a long passage is marked down for its length: at 0 not at all, at 1 in full.",
        },
        {
          type: "p",
          text: "What counts as a word is settled before that. Endings are cut off ([stemming](learn:stemming)) and very common words are skipped ([stop words](learn:stop-words)), and both rules differ from language to language. Chinese and Japanese are written without spaces, so there a program has to find the words first (*segmentation*).",
        },
        { type: "note", title: "What it cannot see", text: "To this search *car* and *automobile* are two words that have nothing to do with each other. A question in other words than the file’s finds nothing, or something else." },
        {
          type: "sum",
          costs: "Next to nothing. It needs a list of the words in every passage, and no model.",
          without: "Leave it out where questions and files are in different languages, since they share no words.",
          here: either(
            "It always runs, with k1 at {bm25/k1:plain} and b at {bm25/b:plain}. By default, endings and common words are those of English, and there is no segmentation.",
            "As the site does it, this search always runs, with k1 at {bm25/k1:plain} and b at {bm25/b:plain}. In Build, the stage [Searching](build:searching) lets a pipeline search “By words” or “By meaning” alone, and sets both numbers. By default, endings and common words are those of English, and there is no segmentation.",
          ),
        },
      ],
    },
    {
      id: "meaning",
      title: "By meaning: vector search",
      blocks: [
        {
          type: "p",
          text: "The other search compares meaning. Every passage was given a [vector](learn:vector) when its file was added, a list of numbers that comes out alike for texts that say similar things. The question gets one too, and the passages with the most similar vectors are found.",
        },
        { type: "example", question: "food", citation: 1, text: "From [the example on the home page](/#example). Meaning search put this passage {example/food/meaning}. In the ten that word search handed on it is {example/food/words}: it speaks of rations and preserved meats, and never of food." },
        { type: "step", id: "question_vector" },
        { type: "step", id: "meaning_search" },
        {
          type: "p",
          text: "It is weak where one word or one digit decides. Two part numbers that differ in a single digit can have nearly the same vector, and so can “is allowed” and “is not allowed”. For an exact match, the words are the better guide.",
        },
        {
          type: "sum",
          costs: "A vector for every passage, made once, and one for every question. Comparing them is quick: see [how many it takes until an index pays](/findings/which-index).",
          without: "Leave it out if people only ever look up codes, names and numbers.",
          here: either(
            "It always runs. Its vectors have {site/dimension:count} numbers, and the question goes through the same model as the passages.",
            "As the site does it, this search always runs. Its vectors have {site/dimension:count} numbers, and the question goes through the same model as the passages. In Build, the stage [Searching](build:searching) lets a pipeline do without it, and the stage [Turning into vectors](build:vectors) sets the model.",
          ),
        },
      ],
    },
    {
      id: "both",
      title: "Both, merged: hybrid search",
      blocks: [
        {
          type: "p",
          text: "Which search is the better one depends on the files and on the question, and you do not know that beforehand. So both are run, and their lists are made into one. This is called hybrid search.",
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
            { name: "Merge by place", term: "reciprocal rank fusion (RRF)", text: "Only the places in the two lists count, as above. There is nothing to set up beyond one constant, and [the paper that introduced it](http://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf) calls the choice of 60 “not critical”.", costs: "What the scores could have told. A first place that won by far counts like one that won by a hair." },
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
          text: "The merge has a price. A passage that only one search found stands behind those that both found, even if it was first. On the Wikipedia articles, the answer was in first place for {rank-fusion/wikipedia_recall_at_1_merged:share} of the questions after the merge, and for {rank-fusion/wikipedia_recall_at_1_words:share} with word search alone.",
        },
        {
          type: "note",
          title: "The same name, another sum",
          text: either(
            "Tools do not agree on the constant. The paper, [Elasticsearch](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion) and this site take 60 and count places from 1. [Qdrant](https://qdrant.tech/documentation/concepts/hybrid-queries/) takes 2 and counts from 0. There, first in one list beats fifth in both. Set the constant yourself when you change tools.",
            "Tools do not agree on the constant. The paper and [Elasticsearch](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion) take 60 and count places from 1, and so does this site while you choose nothing else. [Qdrant](https://qdrant.tech/documentation/concepts/hybrid-queries/) takes 2 and counts from 0. There, first in one list beats fifth in both. Set the constant yourself when you change tools.",
          ),
        },
        {
          type: "sum",
          costs: "Both searches together, and no more: the merge itself is a short sum.",
          without: "Use one search alone if a test with your own questions shows it clearly ahead, or if only the very first passage counts.",
          here: either(
            "It is always on, by place. The admin can change the constant. Merging by score has not been measured here.",
            "As the site does it, both searches run and are merged by place, and the admin can change the constant. In Build, the stage [Searching](build:searching) has “Merge by place” with a constant of your own, and “Merge by score” with a weight of your own. Merging by score has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "filters",
      title: "Only some files: metadata filters",
      blocks: [
        {
          type: "p",
          text: "Often you know where the answer is: in this contract, in the minutes of last year. A filter keeps the search to passages with a certain fact beside them, such as their file, a date, a kind or a language. Such facts are called *metadata*.",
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
        { type: "note", title: "What others may not find", text: "The same filter keeps files private. On this site it always comes first: a passage that you may not read is not searched, and does not count in how rare a word is either." },
        {
          type: "sum",
          costs: "Nothing in a small library. Somebody has to note the facts when a file is added.",
          without: "Leave it out if you do not know where the answer is. A filter that is too narrow is worse than none.",
          here: either(
            "When you ask, you can choose the file to look in. No other filter is set, and none is taken from the question.",
            "When you ask, you can choose the file to look in. As the site does it, no other filter is set, and none is taken from the question. In Build, the stage [Searching](build:searching) can keep a pipeline to some files, some kinds of file, files added after a certain day, or passages that name a certain year. With “By rules” in the stage [The question](build:question), a question that names a file is searched for in that file alone.",
          ),
        },
      ],
    },
    {
      id: "how-many",
      title: "How many to send: top k",
      blocks: [
        {
          type: "p",
          text: "The merged list is longer than what the chat model gets. Somewhere it has to be cut off. More passages hold the answer more often, and give the model more to read that has nothing to do with it.",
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
          text: "The questions about Wikipedia were written by people who had the paragraph in front of them, and share its words. Those about papers came from people who had read only the title and the abstract. If your readers are like the first, the finding advises three to five passages. If they are like the second, it advises ten.",
        },
        { type: "note", title: "A longer list is another list", text: either(
          "Asking for more than {site/fetched:count} passages makes both searches hand on longer lists, and the merge then puts other passages first. Compare settings by asking again, and not by reading further down.",
          "As the site does it, asking for more than {site/fetched:count} passages makes both searches hand on longer lists, and the merge then puts other passages first. Compare settings by asking again, and not by reading further down.",
        ) },
        {
          type: "sum",
          costs: "Text to read, and to pay for, with every question. On the papers, three passages came to {how-many-passages/papers_chars_with_3_size_500:chars} on average and ten to {how-many-passages/papers_chars_with_10_size_500:count}.",
          without: "There is always a number. The alternative is a length: fill the prompt up to so many characters, which is fairer when passages differ in size.",
          here: either(
            "You choose it for every question. Whether answers get better with more passages, and not only the chance that the answer is among them, has not been measured here.",
            "You choose it for every question. A pipeline from Build brings “A number of passages” of its own, or “An amount of text”, from the stage [What is sent](build:sent). Whether answers get better with more passages, and not only the chance that the answer is among them, has not been measured here.",
          ),
        },
      ],
    },
    {
      id: "nothing-fits",
      title: "When nothing fits: a similarity threshold",
      blocks: [
        {
          type: "p",
          text: "Word search can come back with nothing. Meaning search cannot: some passage is always the nearest, however far away it is. Ask your lease about the weather, and you get the three passages of the lease that are least unlike the weather.",
        },
        {
          type: "p",
          text: "A threshold drops every passage that is less similar than a number you set. If none is left, the honest answer is “not in your files”, and the chat model need not be asked. The number has to be found by trying: similarities run higher with one embedding model than with another, so a threshold from somebody else’s guide means nothing for yours.",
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
          costs: "Nothing to run. Set too high, it hides right passages.",
          without: "Leave it out until you have tried it on questions of your own.",
          here: either(
            "No threshold is set. The list is always filled, and the instructions ask the chat model to say when the answer is not in it. How often it does so has not been measured here.",
            "As the site does it, no threshold is set. The list is always filled, and the instructions ask the chat model to say when the answer is not in it. How often it does so has not been measured here. In Build, “Nothing below a limit” is in the stage [What is sent](build:sent), and the limit is for you to find. If no passage reaches it, the chat model is not asked.",
          ),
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
      text: "Then see what one search does alone. In the stage “Searching” of Build, choose “By words”, type the second wording and press “Compare”: what the words alone find stands beside what the site finds. Then do the same with “By meaning”.",
      href: stageHref("searching"),
      label: "Go to Build",
    },
  ),
  build: "How the lists are merged, how many passages are sent, and which files are searched can be chosen there, and tried on your own files before you save it.",
  measured: {
    by: ["rank-fusion", "how-many-passages"],
    not: more(
      "Filters, thresholds and merging by score have not been measured here. All of the shares above are from texts in English, with one embedding model.",
      NOT_YET,
    ),
  },
};
