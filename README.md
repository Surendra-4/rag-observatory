# The RAG Observatory

[![CI](https://github.com/Surendra-4/rag-observatory/actions/workflows/ci.yml/badge.svg)](https://github.com/Surendra-4/rag-observatory/actions/workflows/ci.yml)

A local-first retrieval-augmented generation platform. Ingest your documents, search them with hybrid BM25 + vector retrieval, and get answers with citations from a local or hosted LLM.

FastAPI backend, Next.js frontend. Runs entirely on your own machine, or online for free on Vercel.

## Features

- **Hybrid retrieval.** BM25 and dense vectors, fused with Reciprocal Rank Fusion. Optional cross-encoder reranking and LLM query expansion (multi-query, HyDE).
- **Citations.** An answer cites the passages it used by number, and every passage carries its document, page, chunk and per-retriever rank.
- **Follow-up questions.** A follow-up is read in the light of the conversation so far and restated on its own before it is searched for. Conversations are kept with your account: a reload does not lose them, and you can carry on with one on another device.
- **Private files.** What someone adds is theirs alone to search and delete. The admin can share a file with everyone, and cannot read anyone else's files or questions in the app.
- **Large files.** The web form sends a big file in parts, so the 4.5 MB request limit of a serverless host is not the limit on a file.
- **Adding in the background.** Files are sent and read while you carry on; a small dock shows how far each has got and what went wrong.
- **Nine formats.** PDF, DOCX, XLSX, CSV/TSV, JSON, SQLite, Markdown, plain text, and images through OCR.
- **Index lab.** Build named FAISS indexes from 11 recipes, benchmark them against exact search on your own corpus, and switch the live index without a restart.
- **Any chat model.** Ollama locally, or OpenAI, Anthropic, Gemini, Groq and OpenRouter, selectable at runtime. Provider keys are encrypted at rest.
- **Accounts.** Email/password sign-in (with a mail server, the address is confirmed by a code) and Google/GitHub sign-in, admin and member roles, an Account page to change your password, sign out on every device or delete your account with everything in it, and per-user usage stats.
- **Limits.** With sign-in required, sign-in, sign-up, password resets, questions, searches and uploads are limited per account or per network.
- **Observability.** Per-stage retrieval traces, a metrics dashboard and a Prometheus endpoint, for the admin.
- **Multilingual.** An opt-in profile swaps in multilingual models and leaves the English defaults alone.

## Quickstart

You need Python 3.10+ and Node 20.19+. Optional: [Ollama](https://ollama.com) for local answers, Tesseract for OCR.

```bash
# Backend: http://localhost:8000 (API docs at /docs)
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-local.txt
python -m src.api
```

```bash
# Frontend: http://localhost:3000
cd frontend
cp .env.example .env.local
npm install && npm run dev
```

The first start downloads an 80 MB embedding model. The web app asks you to create an account, which is stored locally in `var/app.db`. Search works straight away. Asking questions needs a chat model: run `ollama pull llama3.2`, or add a provider key in **Settings**.

```bash
curl -X POST localhost:8000/api/v1/ingest/text -H 'Content-Type: application/json' \
  -d '{"documents": ["The RAG Observatory is a local-first hybrid RAG platform."]}'
curl -X POST localhost:8000/api/v1/search -H 'Content-Type: application/json' \
  -d '{"query": "What is the RAG Observatory?", "k": 3}'
```

With Docker (backend only): `docker build -t rag-observatory . && docker run -p 127.0.0.1:8000:8000 rag-observatory`

## How retrieval works

```
query ─ expand (optional) ─┬─ vector search ─┐
                           └─ BM25 search ───┴─ RRF fusion ─ rerank (optional) ─ results + citations
```

RRF combines *ranks*, not scores, so unbounded BM25 scores and cosine similarities need no normalization and there is no weight to tune per corpus. The two result lists are joined on a content-derived `chunk_id`, so the same paragraph in two documents keeps two separate citations.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers the design in more depth.

## Benchmarks

Measured on Apple Silicon against exact search. Raw results are in [`experiments/artifacts/`](experiments/artifacts/).

**3,489 chunks from two ML textbooks** (384 dimensions, k = 10)

| Index | Recall@10 | p50 latency | Size |
|---|---|---|---|
| Flat (exact) | 1.000 | 0.132 ms | 5.5 MB |
| HNSW | 0.998 | 0.092 ms | 6.5 MB |
| IVF | 0.954 | 0.045 ms | 5.7 MB |
| IVF-PQ | 0.536 | 0.041 ms | 0.75 MB |

**100,000 synthetic clustered vectors**

| Index | Recall@10 | NDCG@10 | p95 latency | Size |
|---|---|---|---|---|
| Flat (exact) | 1.000 | 1.000 | 3.99 ms | 158 MB |
| HNSW | 0.974 | 0.984 | 0.14 ms | 185 MB |
| IVF | 1.000 | 1.000 | 0.37 ms | 159 MB |
| IVF-PQ, default parameters | 0.060 | 0.050 | 0.07 ms | 6.6 MB |

HNSW is the default: close to exact, and it needs no training. IVF-PQ is far smaller but has to be tuned to the data before it is usable.

A small multilingual check (17 documents, 13 queries) guards against regressions: English recall@5 stays at 1.00 under the multilingual profile. It is too small to say more than that.

## Configuration

Settings come from environment variables or a `.env` file. [`.env.example`](.env.example) lists them all.

```bash
VFR_VECTOR_STORE__BACKEND=faiss     # chromadb (default) | faiss
VFR_RERANKER__ENABLED=true
VFR_QUERY_EXPANSION__ENABLED=true
VFR_CACHE__BACKEND=memory           # none (default) | memory | redis
VFR_PROFILE=multilingual            # english (default) | multilingual | multilingual_quality
```

## Running it online

[DEPLOYMENT.md](DEPLOYMENT.md) puts the frontend and backend on Vercel's free plan, with documents in a free Postgres database. Hosted mode leaves out what needs a lasting disk or a big machine: the index lab, background jobs, local Ollama models, OCR and the multilingual profiles.

## Development

```bash
pip install -r requirements-dev.txt
ruff check . && mypy && pytest -m "not slow"
cd frontend && npm run typecheck && npm test
```

```
src/
  rag_pipeline.py   orchestration: ingest, search, ask
  api/              FastAPI routes, schemas, middleware
  loaders/          one module per document format
  query_expansion/  multi-query and HyDE
  indexing/ jobs/   named FAISS indexes, built in background jobs
  providers/        chat models and the encrypted key store
  auth/ db/         accounts and usage stats
  cache/ observability/
frontend/           Next.js app
experiments/        benchmark script and results
```

## Limitations

- Everyone's documents are held in one index and filtered per person at search time, which suits thousands of passages rather than millions.
- Adding files never holds the page, but the work is not all in the background everywhere. A full local server reads files in a background job; those jobs live in its memory, so a restart loses any still running, and the app says so. The hosted site has no background jobs: each request waits while the server reads what it carried (a few megabytes at most), so closing the tab during that request can lose that file.
- The 30 most recent conversations of an account are kept, and of a very long one its latest part. An answer reaches your other devices once it is finished, when they next open the app or come back to it.
- Private means private from other members, not from whoever runs the server.
  - The app never shows the admin another person's files or questions. The dashboard shows the admin's own searches in full and, of everyone else's, only counts and timings; the server log holds sizes, counts and ids, and an account's email address when the account is made or its password is reset. It is written never to hold a question, an answer, a passage or a file name; the one exception is an error nothing else handled, which is logged in full and can quote what the request carried.
  - But the admin chooses the chat model, and every question is sent to that provider together with the passages it is answered from. Where people sign in, the provider's address can only be changed to one the operator has allowed (`VFR_LLM__ALLOWED_BASE_URLS`).
  - Files are stored unencrypted on the server's disk. In the database of a hosted server they can be encrypted (`VFR_DATABASE__ENCRYPT_PASSAGES`): that keeps a copy of the database from being read, and does nothing against whoever runs the server, who holds the key.
  - Conversations are stored in the accounts database, encrypted in the same way whenever `VFR_SECRET_KEY` is set, which a hosted server needs. What an answer says of a file stays in the conversation after the file is deleted.
- Members are sent no exact server timings, and a member's search takes the same time however much other people have stored (under 0.1 ms between none and 20,000 other passages, on every store). Two things still show through to someone timing their own requests: the first search after the library changes is quicker for a member who can read every file, and adding a file takes longer on a fuller server.
- Without sign-in required (`VFR_AUTH__REQUIRED=false`, the default for a local install) everyone who can reach the server may administer it, including replacing or emptying the library, and reading how every search ran. Turn sign-in on before sharing a server with people you would not hand that to.
- With sign-in required, sign-in, sign-up, password resets, questions, searches, uploads and saving conversations are limited per account or per network (`VFR_LIMITS__*` in [`.env.example`](.env.example)). Behind a proxy or tunnel, set `VFR_API__TRUSTED_PROXIES`, or everyone counts as one network. Someone who knows an email address can, from enough networks, use up its sign-in attempts for an hour. Read [DEPLOYMENT.md](DEPLOYMENT.md) before putting it online.
- Confirming the address someone signs up with, and resetting a forgotten password, need a mail server (`VFR_AUTH__SMTP_*`). Without one, anyone can sign up with an address that is not theirs, and a server that requires sign-in cannot reset a password and says so; someone still signed in can change theirs on the Account page.
- The online chat providers were checked against each provider's documentation in December 2026 but have not been run against the live services. The first question asked with a real key is the real test.

## License

[MIT](LICENSE)
