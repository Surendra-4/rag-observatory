# How the findings are measured

Every post under Findings answers one question, and every number in it comes from a results file that a script in this
folder wrote. There are six:

| Script | Question | Writes, in `frontend/src/content/findings/` |
| --- | --- | --- |
| `chunk_size.py` | Which passage size finds the answer? | `chunk-size.json` |
| `rank_fusion.py` | Does merging two searches help? | `rank-fusion.json` |
| `second_reading.py` | Is a second reading worth its time? | `second-reading.json` |
| `how_many_passages.py` | How many passages should go to the chat model? | `how-many-passages.json` |
| `which-index.ts` | Which index should you build? | `which-index.json` |
| `how-small.ts` | How small can a vector get before search suffers? | `how-small.json` |

The first four are about finding the right passage and share their code: `data.py` gets the data, `harness.py` searches
and measures, `results.py` checks a results file and writes it. The last two are about indexes and measure the index
lab's own code. `which_index_vectors.py` and `how_small_vectors.py` make the vectors they work on.

Everything below is run from the repository's root, with the [backend installed](../../README.md#run-it-yourself).

## Run one of the first four again

```
python scripts/fetch_models.py
python scripts/findings/rank_fusion.py
```

The other three are run in the same way. The first run downloads the data sets. What the models gave is kept in
`var/findings/made`, which git ignores, so a second run takes minutes and writes the same numbers. It says whether it
did. Only what `made` says of the run itself changes: the day, how long it took, the commit and the machine. To make
everything again, set that folder aside.

From nothing the models have hours of work to do, most of it for `chunk_size.py`. For the files here they were called
several times at once, each call with one processor thread, which takes a third of the processor time. For the 288
passages and 18 questions that were tried both ways, the vectors and scores were the same to the last bit.

What is kept counts only for the code that made it. When the embedder went from batches of 32 to batches of 8, and long
texts got a limit, 38,863 passages were embedded anew and 400 questions read again. All of it came out the same to the last
bit, so the rest was carried over to the new code.

`FINDINGS_PROCESSES` says how many processes `chunk_size.py` and `how_many_passages.py` may use at once. Without it they
take ten, or as many as there are processors. For `which-index.ts` it is how many indexes are built at once, else four.

### Times

`chunk_size.py` measures how long passages take to embed, and `second_reading.py` how long a search and a second reading
take. A time counts only if everything else on the machine kept no more than a tenth of its processors busy meanwhile. A
script waits ten minutes for that, or as many seconds as `FINDINGS_PATIENCE` says, and then writes its file without
times. Its tables say "not measured" in their place.

`second-reading.json` holds its times. Of its 60 questions 16 were timed with the search code as it is now, and 44 just
before its last changes. The 16 were timed both times, and the middle one took at most 4% longer the second time.
**`chunk-size.json` holds none**, because the machine was not quiet for long enough. To add them, run `chunk_size.py` again
when it is. Times are kept too once they are measured, and all other numbers stay
as they are.

## Run one of the last two again

They need the site's packages as well (`npm install` in `frontend/`) and a FOLDER of your choice for the vectors:

```
python scripts/fetch_models.py
python scripts/findings/how_small_vectors.py FOLDER
frontend/node_modules/.bin/esbuild scripts/findings/how-small.ts --bundle --platform=node --format=esm \
  --tsconfig=frontend/tsconfig.json --outfile=FOLDER/how-small.mjs
node FOLDER/how-small.mjs FOLDER
```

`which-index.ts` goes the same way, with `which_index_vectors.py`, and takes the results file as a second argument:

```
node FOLDER/which-index.mjs FOLDER frontend/src/content/findings/which-index.json
```

It needs about 6 GB of memory and took two hours here. The same vectors give the same shares every time; the times are
those of the machine. A search is timed while at most half of the processors are busy. Where no such moment came, the
time is kept and listed in the table `crowded` of the results file. With `times` as a third argument the script takes only
those times again. After a change to the code of one kind, name it too, as in `times trees`: then that kind is measured anew
in every size. With `write` the script measures nothing and writes the file from what it kept in `FOLDER/measured.json`.

## The data

For the first four:

| Set | What is searched | What is asked | License |
| --- | --- | --- | --- |
| [SQuAD 1.1](https://rajpurkar.github.io/SQuAD-explorer/), development set | 48 Wikipedia articles, all at once | 10,570 questions | CC BY-SA 4.0 |
| [Qasper 0.3](https://allenai.org/data/qasper), development set | 253 research papers, each on its own | 645 questions | CC BY 4.0 |
| [SciFact](https://github.com/allenai/scifact), training and development sets | 5,183 abstracts of papers, all at once | 693 claims | CC BY 4.0, abstracts ODC-By 1.0 |

`data.py` holds the address and the checksum of each file, and refuses a file that is not the one that was measured.

Three sets, because each is weak where another is strong:

* In SQuAD every answer is marked to the letter, and there are many questions. But people wrote them while looking at
  the paragraph with the answer, so they use its words. That flatters word search.
* In Qasper people asked about a paper of which they had seen only the title and the abstract, and other people marked
  the answer in the full text. This is close to asking about a file you have not read. There are fewer questions.
* In SciFact the claims come from papers that cite the abstract, not from the abstract itself. It is a library of many
  small files.

Left out: questions that the paper does not answer, or answers with yes or no, in a table or in a picture, because
there are no words to look for. Also Qasper's test set, which its makers ask people to keep for a last check.

For the last two, which ask how many of the true nearest passages an index finds and need no marked answers:

| Script | What is searched | What is asked | License |
| --- | --- | --- | --- |
| `which-index.ts` | the first 100,000 passages of the [Simple English Wikipedia with vectors](https://huggingface.co/datasets/Supabase/wikipedia-en-embeddings), and smaller parts of them | 100 questions people typed into Google, from [Natural Questions](https://github.com/google-research-datasets/natural-questions) | vectors MIT, texts CC BY-SA, questions CC BY-SA 3.0 |
| `how-small.ts` | all 281 papers of Qasper's development set, cut into 17,706 passages | the 939 questions about them | CC BY 4.0 |

## What was cut to save time

* Of Qasper only the development set is used, not its larger training set.
* The second reading is asked 400 questions of each set, drawn at random with a fixed seed. Its intervals are wider for
  it. It reads 10 or 20 passages, and not more.
* Eight passage sizes are tried on Wikipedia, and five on the research papers. SciFact takes no part in that, nor in how
  many passages to send: most of its files are shorter than the larger sizes.
* The overlap is varied on Wikipedia only, for passages of 500 characters.

## What counts as right

A passage is right if it holds, whole, words that a person marked as the answer, at the place where they were marked.
If several people marked different words, any of them will do. The same words somewhere else in the file count as a
miss, even where they answer the question. So the shares are lower than what a reader would call right, and what they
are good for is to compare one setting with another.

For the two scripts about indexes, right means one of the ten nearest passages that the exact scan finds.

## What is measured

* **In the first 1, 3, 5 or 10**: the share of questions with a right passage among the first so many.
* **Mean reciprocal rank**: 1 divided by the place of the first right passage, or 0 if it is not among the first ten,
  averaged over all questions.
* **In so many characters**: passages are taken in the order of the search until they fill a prompt of that length, and
  the last one is cut off there. This is how to compare small passages with large ones.
* **Intervals**: every comparison is made question by question. The files are then drawn again, with all their
  questions, 10,000 times. The interval holds the middle 95 of every 100 results. Where it includes 0 there is no clear
  difference. A difference that lies right between two tenths of a point, such as 5.25, is written as the one between
  the two shares as the pages print them (71.3% and 66.0%: 5.3 points).

## What is the product's own

The chunker, the embedder, the word search, the merge and the reranker are the product's classes with its default
settings, set up as on the hosted site. Each run holds a sample of its answers against the product's own search, and
stops if they differ. One thing is not in the product: "In turns", which takes one passage from each search in turn and
shows what two searches give without the merge's formula.

The indexes are those of the index lab (`frontend/src/lib/lab/`), the same code that runs in the browser, here under Node.

## What this does not tell

* No chat model takes part. An answer that reached the prompt can still be missed or misread there, and a longer prompt
  can make that worse.
* A small passage can hold the words of an answer without the lines around it that make sense of them.
* There is one embedding model, one reranker and one language, English. Another model may want another passage size.
* The best of several settings is always a little flattered by having been picked on the same questions.
* A research paper is short beside a large passage. Ten passages of 2,000 characters are most of the paper, so nearly
  every answer is among them, and the search had little to do with it.
* Large passages are only partly read by the embedding model, which stops after 256 tokens. Another model may read more,
  and then do better with them.
* The times of the indexes are those of JavaScript, one comparison after another. A library such as FAISS compares many
  numbers in one step, and was not tried here. An index may begin to pay at another size there.
