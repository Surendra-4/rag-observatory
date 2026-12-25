# Dockerfile — The RAG Observatory backend (FastAPI + hybrid-RAG pipeline).
#
# The Next.js frontend deploys separately (Vercel); this image is the API only.
# Build:  docker build -t rag-observatory .
# Run:    docker run -p 127.0.0.1:8000:8000 -v rag-indices:/app/indices -v rag-var:/app/var rag-observatory
#
# That is enough to add files and search: they are kept in the first volume, and the accounts, in
# SQLite, in the second. Answers need a chat model as well. An Ollama on the same machine is not found
# by itself, because "localhost" inside the container is the container. Tell the server where it is:
#           -e RAG_LLM__BASE_URL=http://host.docker.internal:11434
# On Linux that name has to be given too (--add-host=host.docker.internal:host-gateway), and Ollama has to
# listen where containers can reach it (OLLAMA_HOST=172.17.0.1). Or save the key of a hosted provider in
# Settings. Everything else, such as DATABASE_URL for Postgres, is set with --env-file .env.

# Named to the last number: before 3.11.16 (CVE-2026-3276) one added file full of
# combining accents can keep a processor busy for hours.
FROM python:3.11.18-slim AS base

# System deps:
#   tesseract-ocr — the image-OCR document loader (pytesseract needs the binary)
#   libgomp1      — OpenMP runtime used by faiss-cpu
#   curl          — container HEALTHCHECK
RUN apt-get update && apt-get install -y --no-install-recommends \
        tesseract-ocr \
        libgomp1 \
        curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first so the (slow) ML-stack layer is cached across code changes.
COPY requirements.txt requirements-local.txt ./
RUN pip install --no-cache-dir -r requirements-local.txt

# Application code (backend only — no tests/docs/frontend in the runtime image).
COPY src ./src

# Run as a non-root user; pre-create the writable runtime dirs.
RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /app/var /app/indices \
    && chown -R appuser:appuser /app
USER appuser

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HOME=/app/var/hf \
    RAG_API__HOST=0.0.0.0

EXPOSE 8000

# Generous start-period: the first boot downloads the embedding model.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD curl -fsS http://localhost:8000/health || exit 1

# Factory entrypoint (the app is factory-only by design — no import-time model load).
CMD ["uvicorn", "src.api.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
