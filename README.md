# The RAG Observatory

[![CI](https://github.com/Surendra-4/rag-observatory/actions/workflows/ci.yml/badge.svg)](https://github.com/Surendra-4/rag-observatory/actions/workflows/ci.yml)

A study platform for retrieval-augmented generation (RAG). You load your own files, ask them questions, and can open every step between a question and its answer. It is a learning guide for people who want to understand RAG by using it: students, developers, anyone curious. You do not need to know the vocabulary to start.

RAG lets a language model answer from texts it was never trained on: a program finds the passages that fit a question, and hands them to the model together with it. Most tools show you the answer and a list of sources. Here you also see how the passages were found and what exactly the model was sent, and you can change the parts and watch what that does.

**Open it at [ragobservatory.com](https://ragobservatory.com).** The home page, How it works and Findings can be read by everyone. For files of your own you make an account.

The code is public: a Python server (FastAPI) and a website (Next.js) that you can also run [on your own machine](#run-it-yourself).

## What you can do there

**Files.** Add PDF, Word, Excel, CSV, JSON, SQLite, Markdown and text files, or paste a text. Each file has a page that shows what happened to it: what was read, the passages it was cut into, and the vector made of each. You can try there how another passage size would cut a text.

**Ask.** Ask in plain words and get an answer that cites its passages by number. Under it are eight steps to open:

1. the question as it was searched,
2. meaning search (vectors),
3. word search (BM25),
4. the merge of the two (RRF),
5. the second reading (reranker),
6. what was sent on,
7. the exact prompt,
8. how the answer ended.

Each shows its passages, ranks and scores, and a step that did not run says why. You can ask follow-up questions, and your conversations are kept with your account.

**Build.** Put together a pipeline of your own in twelve stages, from cleaning the text to working on a question in several steps, and try most of the choices on your files before you save it. You can then ask through it in Ask, share it as a link, or take it elsewhere as a file or as code for LangChain or LlamaIndex.

**Evaluate.** Write test questions about your files, mark the words that answer them, and measure what a pipeline finds, answers and takes, by 29 metrics. A chat model judges the answers for nine of them, and two pipelines can be compared on the same questions.

**Indexes.** Build vector indexes over your own passages and measure what each one finds, how long it takes and how much memory it needs. There are fourteen kinds, from the exact scan through clusters, trees and graphs to one you put together yourself. Among a few thousand passages the exact scan is already instant, so a stress test shows on made-up vectors what changes with many more. The indexes are built, searched and measured in your browser and never leave it.

**How it works.** A course of thirteen chapters, from what RAG is to running it for others, and a glossary of its terms. Each chapter says what a thing costs, when to do without it, what this site does about it, and where to try it. A plain name always comes first, with its usual term beside it.

**Findings.** Questions put to the test on this very pipeline, each with its numbers, how they were measured and where they could be wrong:

- [What chunk size should you choose?](https://ragobservatory.com/findings/chunk-size)
- [Is reciprocal rank fusion actually useful?](https://ragobservatory.com/findings/rank-fusion)
- [Should a second model read the best passages again?](https://ragobservatory.com/findings/second-reading)
- [How many passages should you hand to the model?](https://ragobservatory.com/findings/how-many-passages)
- [Which index should you build?](https://ragobservatory.com/findings/which-index)
- [How small can a vector get before search suffers?](https://ragobservatory.com/findings/how-small)

The scripts behind them are in [`scripts/findings/`](scripts/findings/README.md), so you can run them again.

## Who can see what you add

Only you can search and open the files you add, and only you see your questions. The app shows them to nobody else, the admin of the site included, and nobody else can delete them in the app. Every file belongs to the account that added it: nobody can add one for everyone. Three things you should know all the same:

- Every question is sent to the chat model that whoever runs the site has chosen, together with the passages it is answered from. On the hosted site that is a model of an outside provider.
- Whoever runs a server can read what is stored on it. Private here means private from the other people who use it.
- The site counts how it is used: which pages and features each account uses, in which hour, how often and how long it took. It never counts what you typed or added, and sends nothing of it to another company. The admin sees totals over all accounts but their own and, on an admin page, each account's name, address, when it was last active and how often it asked, searched and added files. This is on by default, and a switch on your Account page turns it off and deletes what was counted for you.

The [Privacy page](https://ragobservatory.com/privacy) says what is stored, for how long, and how to delete it.

## Run it yourself

You need Node 20.19 or newer, and Python 3.11 or 3.12. On 3.12 one package is compiled during the install, which takes a C++ compiler and Python's header files; on 3.11 nothing is. Newer versions of Python are not supported yet. Python 3.10 no longer is: it gets no security fixes any more, and two packages that read files have theirs only from 3.11 on.

```bash
git clone https://github.com/Surendra-4/rag-observatory.git
cd rag-observatory
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-local.txt
python -m src.api
```

The install is large, because PyTorch is in it: 6.5 GB on Linux. The first start downloads the embedding model as well (about 90 MB). The server is then at http://localhost:8000, needs about 1 GB of memory, and describes its API at http://localhost:8000/docs. In a second terminal, start the site:

```bash
cd rag-observatory/frontend
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000 and make an account. It stays on your machine, in `var/app.db`, and your files stay in `indices/`. (A `DATABASE_URL` in the environment or in `.env` puts the accounts in that database instead. The log says at the start which one is used.)

Adding files, searching, every step of a search and the Indexes room work at once. Written answers need a chat model: run `ollama pull llama3.2` with [Ollama](https://ollama.com) and choose it in **Settings**, or save a key there for OpenAI, Anthropic, Google Gemini, Groq or OpenRouter. To read text out of images, install Tesseract.

**Which Python.** Take a release with the fix for CVE-2026-3276: 3.11.16, 3.12.14 or later. Without it, one added file full of combining accents can keep a processor busy for hours. A Linux distribution can have the fix under an older number.

**From the command line.** Everything the site does goes through the API:

```bash
curl -X POST localhost:8000/api/v1/ingest/text -H 'Content-Type: application/json' \
  -d '{"documents": ["The RAG Observatory is a place to study retrieval-augmented generation on your own files."]}'
curl -X POST localhost:8000/api/v1/search -H 'Content-Type: application/json' \
  -d '{"query": "What is the RAG Observatory?", "k": 3, "return_steps": true}'
```

The text joins what is in the library. With `"reset": true` beside it, it replaces everything there, on a server without sign-in as this one; with sign-in, your own files alone.

**With Docker**, the server only:

```bash
docker build -t rag-observatory .
docker run -p 127.0.0.1:8000:8000 -v rag-indices:/app/indices -v rag-var:/app/var rag-observatory
```

The two volumes keep the files and the accounts when the container is replaced. To use an Ollama that runs outside the container, set `RAG_LLM__BASE_URL` to an address the container can reach; with Docker Desktop that is `http://host.docker.internal:11434`.

**Online.** [DEPLOYMENT.md](DEPLOYMENT.md) puts the site and the server on Vercel's free plan, as the live site is, or the server on your own machine behind a tunnel. Read it before you share a server with anyone: as installed above there is no sign-in on the API, and everyone who can reach it may administer it.

## How an answer is made

```
question ─ reword (optional) ─┬─ meaning search (vectors) ─┐
                              └─ word search (BM25) ───────┴─ merge (RRF) ─ second reading (optional) ─ prompt ─ answer + citations
```

The merge is Reciprocal Rank Fusion. It combines ranks and not scores, so the unbounded scores of BM25 and the cosine similarities of the vectors need no common scale, and there is no weight to tune for each library. A passage keeps an id made from its content and its document, so the same paragraph in two documents stays two sources.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design: what is stored where, who may see what, how the hosted form works, and the known gaps.

## What else is in it

- **Accounts.** Email and password, Google and GitHub; an admin and members; limits on how often each may ask, search and add.
- **The FAISS indexes of a server.** On your own machine the admin can also build FAISS indexes from ten recipes, compare them with an exact search, and choose which one answers.
- **Rewording the question** with the chat model before the search (multi-query and HyDE), off by default.
- **Many languages.** A setting swaps in multilingual models.
- **Metrics** for the admin: a dashboard with how the server runs and how the site is used, traces of recent searches, and a Prometheus endpoint.
- **An admin page** (`/admin`): the accounts, who was active, and how the site is used. For the admin alone, signed in and with a confirmed address.

Those FAISS indexes were measured in June 2026 over 100,000 made-up vectors in clusters (384 numbers each, the nearest 10 asked for, on Apple Silicon):

| Index | Recall@10 | Time for a search (95th percentile) | Size |
|---|---|---|---|
| Flat (exact) | 1.000 | 3.99 ms | 158 MB |
| HNSW | 0.974 | 0.14 ms | 185 MB |
| IVF | 1.000 | 0.37 ms | 159 MB |
| IVF-PQ, default settings | 0.060 | 0.07 ms | 6.6 MB |

Recall@10 is the share of the true ten nearest that an index found. IVF-PQ is by far the smallest and has to be tuned to the data before it is of use. The graph was built with FAISS's own `efConstruction` of 40; the default here is now 200, which builds slower and finds more. The raw results are in [`experiments/artifacts/`](experiments/artifacts/), with a second run over 3,489 passages from two textbooks.

## Settings

Settings come from the environment or from a file `.env` in the project folder. [`.env.example`](.env.example) lists every one with its default and what it does. A few to begin with:

| Setting | Default | What it does |
|---|---|---|
| `RAG_CHUNKER__CHUNK_SIZE` | `500` | about how many characters go into a passage |
| `RAG_RERANKER__ENABLED` | `false` | the second reading |
| `RAG_QUERY_EXPANSION__ENABLED` | `false` | rewording the question before the search |
| `RAG_VECTOR_STORE__BACKEND` | `chromadb` | where the vectors are kept; the other choice is `faiss` |
| `RAG_PROFILE` | `english` | the models; `multilingual` and `multilingual_quality` are for many languages |
| `RAG_PIPELINES__ENABLED` | `false` | the rooms Build and Evaluate, and asking through a pipeline of one's own |
| `RAG_USAGE__COUNTED` | `true` | counting how the site is used; `false` turns it off for everyone |

Names that begin with `VFR_`, as they all did before, are still read. Where a setting has both names, the `RAG_` one counts.

## Development

```bash
pip install -r requirements-dev.txt
python scripts/fetch_models.py      # the models of the hosted form; tests that need them are skipped without
                                    # with the name bge_small: another model for the vectors of a pipeline
ruff check . && mypy && pytest -m "not slow"
cd frontend && npm run typecheck && npm test
```

The database tests use SQLite. With `RAG_TEST_DATABASE_URL` set to a Postgres address they run there, as CI does with most of them. Give them a database of their own: every test deletes all that is in it.

```
src/
  rag_pipeline.py     orchestration: add, search, ask
  retrieval_trace.py  the steps of a search and of an answer
  prompting.py        what a chat model is sent: the rules, and apart from them the passages
  api/                FastAPI routes, schemas, rate limits
  loaders/            one module for each file format
  query_expansion/    multi-query and HyDE
  indexing/ jobs/     named indexes, and work in the background
  providers/          chat models and the encrypted store of their keys
  auth/ db/           accounts, sessions and the database
  cache/ observability/
frontend/             the site; frontend/README.md says how it is laid out
scripts/              fetch_models.py; build_example.py, which rebuilds the example on
                      the home page with the real pipeline; try_orders.py, which counts how often
                      a local model obeys a sentence in a file; indexnow.py, which tells search
                      engines that pages have changed; findings/, the experiments. For the live
                      site: smoke.py, which looks whether it is all there; watch.py, which tells the
                      owner when it is not; measure_pages.py, with Lighthouse; audit.py, for known
                      vulnerabilities; backup.py, for copies of the database. DEPLOYMENT.md says
                      when each runs (.github/workflows/)
experiments/          the multilingual check, and the results behind the table above
```

[DESIGN.md](DESIGN.md) describes the look of the site, and [PRODUCT.md](PRODUCT.md) what it is for.

## Limits to know about

- Everyone's documents are in one index, and each search is limited to those the person may read. That suits thousands of passages, not millions.
- The indexes you build in your browser go when you reload the page, and so do the steps of an answer: they are shown until you ask the next question, and saved nowhere.
- The live site takes files of up to 32 MB, and holds 3,000 passages in all and 1,000 for each member. It has no text recognition for images and no local models.
- Files are stored unencrypted on the disk of a server of your own. In the database of a hosted one they can be encrypted, which protects a copy of the database and hides nothing from whoever holds the key.
- A file can hold a sentence that reads like an order to the chat model. The model is given the passages apart from its rules and told not to follow such a sentence. That lowers the risk that a file steers an answer, and does not end it.
- Without a mail server, nobody can reset a forgotten password by email where sign-in is required, and an account can be made with an address that is not the person's own.
- No test here asks a live chat provider. The first question asked with a new key is the real test.

The full list, with the reasons, is under [Known gaps](docs/ARCHITECTURE.md#known-gaps).

## License

[MITNC-1.1](LICENSE), the MIT + No Capture License. It gives everyone MIT-style rights to the code, except the AI labs that its Section 2 excludes. It is a source-available license, not an OSI open-source one, so GitHub lists it as "Other".
