# Architecture

One Python process (FastAPI) holds a single `RAGPipeline`. A separate Next.js app talks to it over HTTP and server-sent events. Embedding and reranking run in-process; chat generation goes to Ollama or a hosted API.

```
Next.js ──HTTP / SSE──► FastAPI (src/api)
                           │
                           ▼
                      RAGPipeline ──► chat provider (Ollama | hosted)
                           │
      ┌──────────┬─────────┼──────────┬───────────┐
   loaders    chunker   embedder   vector store   BM25
                                  (Chroma | FAISS)
```

The frontend depends on the backend only through `frontend/src/lib/api/types.ts`, which mirrors `src/api/schemas.py`.

## Ingestion

1. A loader turns each file into pages of text with provenance. One bad file is reported and never fails the batch.
2. The chunker splits on sentence boundaries, page by page, so each chunk keeps its page number.
3. Chunks are embedded and written to the vector store, then BM25 is rebuilt.

A new corpus is written to one side and swapped in only once it is complete, so a failed ingest leaves the current one searchable. With `reset=false`, documents are added to the corpus, and chunks that are already indexed are skipped.

**Identity.** IDs are derived from content, so they are stable across machines:

```
doc_id   = "doc_" + sha256(normalized text)[:16]
chunk_id = doc_id : chunk_index : sha256(normalized chunk)[:8]
```

Normalization (Unicode NFC and whitespace collapsing) applies only to the hash input. `doc_id` is part of `chunk_id`, so identical boilerplate in two documents stays individually citable. A private document also hashes its owner, so the same file added by two people is two documents.

**Where it is kept.** Vectors, text and metadata go under `indices/` in the project root, whatever directory the server is started from, and are read back when it restarts. (Earlier versions used the starting directory: data found there is still used, with a warning, when the project root holds none.) Deleting a document removes its chunks from the store and rebuilds BM25, and removes every named index and export that holds its text.

**When it cannot be read back.** If the stored library fails to load, or was made with a different embedding model, the server starts without it rather than as an empty library: nothing is searchable, nothing can be added beside it, and the admin is told why on the Files page (others are told only that it is so). Replacing or deleting the library is the way out. One bad start therefore never writes over files that are still on disk.

## Who sees what

Each chunk's metadata carries the `owner_id` of the account that added it. A document with no owner is shared with everyone: that is what the admin's "share" option does, and what documents added without a login or before ownership existed are. A client cannot set the owner through metadata.

A search works out which documents the caller may read (their own and the shared ones) at the moment it runs, from the same object it searches. Everything one search reads (the retriever, who owns what, the fingerprint) is one `Library` object that is replaced whole on every change, so an old "who may read what" is never combined with a newer index, even when a file arrives while a follow-up is being restated. Both retrievers are asked for those documents only, and BM25 is scored by an index of just their chunks, so ranks and scores are the ones a corpus of only those documents would give: nothing about other people's files shows through, not even whether a word occurs in them. When the caller can read everything, no filter is applied. The "look in" choice narrows the same set and can never widen it: naming someone else's document finds nothing, exactly like an id that does not exist.

What would let one account watch another is kept from members too: `/status` counts only what they can read, the corpus fingerprint and the server's counters are for the admin, and the optional cache keeps each account's work (vectors, reworded questions, search results) apart, so neither a hit nor a faster answer says what someone else has.

People delete their own documents; a shared one needs the admin. Wiping or replacing the whole library, which removes everyone's, stays with the admin.

The **corpus fingerprint** is a hash of all chunk IDs. It keys the retrieval cache and decides whether a named index still matches the corpus.

## Retrieval

`RAGPipeline.search()` runs these stages:

1. Look up the full-retrieval cache, keyed on corpus fingerprint, settings, query and `k`.
2. If expansion is on, ask the LLM for alternative phrasings and/or a hypothetical answer (HyDE).
3. For each query, fetch candidates from the vector store and from BM25.
4. Fuse every ranked list with RRF: `score(d) = Σ 1 / (60 + rank(d))`.
5. If reranking is on, rescore the fused pool with a cross-encoder against the *original* query.

**Why RRF.** BM25 scores are unbounded and cosine similarity is not, so a weighted sum needs per-corpus normalization and tuning. RRF uses ranks only. It favours agreement: a document ranked 5th by both retrievers (2/65) beats one ranked 1st by only one (1/61). The cost is that it ignores *how much* better one result is, which is what the reranker is for.

**Expansion trade-off.** Extra phrasings improve recall on short queries but can pull in a generic term that shifts the top result. Reranking against the original query corrects for that.

## Vector stores and named indexes

ChromaDB is the default and needs no setup. FAISS defaults to HNSW, which needs no training and has a query-time accuracy knob (`efSearch`).

`src/indexing/` adds named FAISS indexes on top. A *recipe* (`flat`, `hnsw`, `ivf_pq`, …) becomes a `faiss.index_factory` string, which is validated twice: static checks give readable errors, then FAISS builds an empty index to confirm the string is legal. Builds and benchmarks run as background jobs with streamed progress.

**Live switching** swaps only the vector half of hybrid retrieval and keeps BM25. That is safe because a named index is built from the pipeline's own chunk records, so the `chunk_id` join and the citations still hold. Before switching, the API checks that the index matches the live embedding model, dimension and corpus fingerprint, and returns `409` with a report if it doesn't.

## Chat providers

Every provider implements `generate` and `stream_generate`. OpenAI, Groq and OpenRouter share one implementation. API keys live in an encrypted server-side store and are injected when a provider is constructed; API responses only show whether a key is set and its last four characters.

**Models change faster than this code.** Current hosted models think before they answer and count that against the output limit, and several refuse a temperature. Each provider starts with what its current models expect, and lists the settings a model may refuse. When a provider's 400 names one, it is left out and the request repeated, and the lesson is kept per model (`src/providers/online_base.py`). The built-in model lists are only what is offered before a key is saved; after that the provider's own list is read.

**Citations.** Passages are numbered in the prompt and the model is asked to cite them, so `[2]` in an answer is the second source the API returned.

**Follow-up questions.** `/ask` takes the earlier turns as `history`. The chat model first restates the follow-up so that it can be searched for on its own ("and for pets?" becomes a full question); the answer is then written with the conversation in front of it. Nothing about a conversation is stored on the server.

Chat model, reranker, expansion and retrieval settings can change at runtime. They are stored in `var/runtime_config.json`, on top of the environment defaults.

## Accounts

Accounts and usage stats live in SQLite or Postgres through SQLAlchemy. Passwords are hashed with bcrypt, sessions are signed JWTs, and OAuth uses the authorization-code flow with a state cookie.

With `VFR_AUTH__REQUIRED=true`, every route except sign-in needs a token, and roles apply:

| | Can |
|---|---|
| **Admin** (the first account created) | everything |
| **Member** (everyone else) | search, ask, add and delete their own documents, see their own stats |

Sharing a document with everyone, replacing or wiping the corpus, reading server paths, models and API keys, runtime settings, named indexes, jobs, search traces, server metrics and cache counters are admin-only. `src/api/app.py` attaches the rule to each router, and `tests/test_access_control.py` walks the whole API to catch a route left open. With auth off, which is the default for local use, everything is open.

Password-reset links are emailed after the response has gone, so asking for one takes the same time whether or not the account exists; the database keeps only a hash of the link. Without SMTP settings the link is written to the server log and never returned by the API.

Signing in does the same work whether the account exists, has no password, or the password is wrong. A token carries a stamp of the account's credentials, so a password reset signs out every earlier token. Google and GitHub sign-in accept only an address the provider has verified, and link to an existing account by that address; if the account's own address was never proven (password sign-up does not prove it), its password and earlier tokens stop working at that moment, so whoever created it cannot stay in.

## Hosted mode

`VFR_STORAGE=database` is for serverless hosts, where the disk is wiped and several instances may run at once. `src/api/hosted.py` is the entry point Vercel uses.

- **Documents** live in the `chunks` table with their vectors, and are mirrored in memory. Search is an exact matrix product, which takes under a millisecond at 10,000 chunks, so no vector index is needed.
- **Settings and API keys** live in `app_state`. Keys are encrypted with `VFR_SECRET_KEY`, which must be set.
- **Keeping instances in step.** Every write bumps a version. Each request compares versions with one small query and reloads only what changed (`src/api/sync.py`).
- **Models** run on ONNX Runtime instead of PyTorch, because serverless functions have tight size limits. The embedder gives the same vectors; the reranker uses 8-bit weights.
- **Large files.** The host refuses request bodies over 4.5 MB and its instances share no disk, so the web form sends a bigger file in 3 MB parts. They wait in the database (`uploads`, `upload_parts`) until the last one is in; then the file is put together and ingested like any other upload, by whichever instance gets the request, and only once however many requests ask. Each part must be exactly the size the announced file size implies, one person and the server as a whole may have only so much waiting, and parts nobody finished are swept after an hour.
- **Limits.** `VFR_INGESTION__MAX_CHUNKS` caps the corpus, so uploads can't use up the free compute, and `VFR_INGESTION__MAX_CHUNKS_PER_USER` caps each member's share of it. Metrics and traces are per instance and reset when it stops.

Named indexes, background jobs and Ollama are switched off.

## Caching and metrics

Caches sit behind `SafeCache`, which turns any backend error into a miss. There is no manual invalidation: re-ingesting changes the corpus fingerprint, so old entries become unreachable and expire. Redis values are pickled, so use a Redis you trust.

Cache keys carry the account the work was done for, so what is cached for one account is never read for another. A failed rewording is kept for a minute only.

Metrics are per process and, like the cache counters, for the admin: they add up what everyone does. With several workers, scrape each one at `/api/v1/metrics/prometheus`; with sign-in required the scraper needs the admin's token.

## Concurrency

Searches run in parallel without locks. Ingestion, index switches and settings changes share one lock.

**macOS and OpenMP.** PyTorch and FAISS each bundle an OpenMP runtime. On macOS, training an IVF/PQ index on a background thread while PyTorch is loaded crashes the process. `src/__init__.py` sets `OMP_NUM_THREADS=1` before either library loads, on macOS only. Setting it later through FAISS is too late. `tests/test_faiss_thread_safety.py` guards this.

## Multilingual profiles

| Profile | Embedder | Reranker | BM25 |
|---|---|---|---|
| `english` | all-MiniLM-L6-v2 | ms-marco-MiniLM | English stemmer |
| `multilingual` | multilingual-e5-small | jina-reranker-v2 | no stemmer |
| `multilingual_quality` | bge-m3 | bge-reranker-v2-m3 | no stemmer |

A profile only fills in settings you haven't set yourself. E5's `query:` / `passage:` prefixes are handled inside the embedder. Chinese and Japanese text isn't segmented for BM25, so those languages rely on vector search.

## Known gaps

- There is no rate limiting: sign-in, password-reset requests and uploads can be repeated as fast as the network allows. Put a proxy with limits in front of a public server.
- The first account created is the admin, whoever creates it and whether or not its email was ever proven. Create it yourself before sharing the address.
- A session token cannot be withdrawn on its own. Signing out forgets it in the browser; it stops working when it expires or the password is reset.
- Response times are visible to every caller, and a search takes longer on a larger library, so a member can estimate how much the server holds, though not what.
- Private files are private from other members, not from whoever runs the server (see the README's limitations).
