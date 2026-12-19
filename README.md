# VectorFlow-RAG

[![CI](https://github.com/Surendra-4/vectorflow-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/Surendra-4/vectorflow-rag/actions/workflows/ci.yml)

A local-first retrieval-augmented generation platform. Ingest your documents, search them with hybrid BM25 + vector retrieval, and get answers with citations from a local or hosted LLM.

FastAPI backend, Next.js frontend. Runs entirely on your own machine, or online for free on Vercel.

## Features

- **Hybrid retrieval.** BM25 and dense vectors, fused with Reciprocal Rank Fusion. Optional cross-encoder reranking and LLM query expansion (multi-query, HyDE).
- **Citations.** An answer cites the passages it used by number, and every passage carries its document, page, chunk and per-retriever rank.
- **Follow-up questions.** A follow-up is read in the light of the conversation so far and restated on its own before it is searched for.
- **Private files.** What someone adds is theirs alone to search and delete. The admin can share a file with everyone.
- **Large files.** The web form sends a big file in parts, so the 4.5 MB request limit of a serverless host is not the limit on a file.
- **Nine formats.** PDF, DOCX, XLSX, CSV/TSV, JSON, SQLite, Markdown, plain text, and images through OCR.
- **Index lab.** Build named FAISS indexes from 11 recipes, benchmark them against exact search on your own corpus, and switch the live index without a restart.
- **Any chat model.** Ollama locally, or OpenAI, Anthropic, Gemini, Groq and OpenRouter, selectable at runtime. Provider keys are encrypted at rest.
- **Accounts.** Email/password and Google/GitHub sign-in, admin and member roles, and per-user usage stats.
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
  -d '{"documents": ["VectorFlow-RAG is a local-first hybrid RAG platform."]}'
curl -X POST localhost:8000/api/v1/search -H 'Content-Type: application/json' \
  -d '{"query": "what is VectorFlow?", "k": 3}'
```

With Docker (backend only): `docker build -t vectorflow-rag . && docker run -p 127.0.0.1:8000:8000 vectorflow-rag`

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

[DEPLOYMENT.md](DEPLOYMENT.md) puts the frontend and backend on Vercel's free plan, with documents in a free Postgres database. Hosted mode leaves out what needs a lasting disk or a big machine: the index lab, local Ollama models, OCR and the multilingual profiles.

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
- Ingestion is synchronous: an upload request stays open until it finishes.
- A conversation lives in the browser tab. Nothing is saved, and reloading the page starts a new one.
- Private means private from other members, not from whoever runs the server. The app never shows the admin another person's files, but the admin can read what people searched for (search traces), including a follow-up as it was restated, which can repeat words from an earlier answer; and the files sit unencrypted on the server's disk or database.
- Without sign-in required (`VFR_AUTH__REQUIRED=false`, the default for a local install) everyone who can reach the server may administer it, including replacing or emptying the library. Turn sign-in on before sharing a server with people you would not hand that to.
- There is no rate limiting. Read [DEPLOYMENT.md](DEPLOYMENT.md) before putting it online.

## License

[MIT](LICENSE)
