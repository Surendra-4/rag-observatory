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

**In the background.** On a server that runs jobs (a full local one), `POST /ingest/files` with `background=true`, and finishing an upload in parts with `"background": true`, answer 202 with a job as soon as the files are saved. The job waits for the ingest lock, does what the request would have done, and keeps the same answer as its result. `GET /ingest/jobs` and `GET /ingest/jobs/{id}` show people their own adding jobs (running, or finished in the last hour); to anyone else they do not exist, and the admin's job list shows them as "Add files" without names, result or error and cannot cancel them. They run one at a time on a thread of their own, so one waiting for the lock never holds up an index build. Jobs live in memory: a restart forgets them. The hosted site runs no jobs, ignores `background`, and adds files in the request.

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

A search works out which documents the caller may read (their own and the shared ones) at the moment it runs, from the same object it searches. Everything one search reads (the retriever, who owns what, the fingerprint) is one `Library` object that is replaced whole on every change, so an old "who may read what" is never combined with a newer index, even when a file arrives while a follow-up is being restated. Both retrievers are asked for those documents only, and BM25 is scored by an index of just their chunks, so ranks and scores are the ones a corpus of only those documents would give: nothing about other people's files shows through, not even whether a word occurs in them. The vector half is scored from those documents' own vectors: they are read back from the store once, kept (64 MB per library, least recently used out first; a larger scope is scored afresh each time) and ranked exactly, ties in ingestion order. The store's own filtered search, which looks at the whole library, is not used for it, so how long a search takes does not depend on what others have stored. With sign-in required an account is always searched within its own documents, even when they are every document; without sign-in, and for the server's own callers, no filter is applied. The "look in" choice narrows the same set and can never widen it: naming someone else's document finds nothing, exactly like an id that does not exist.

What would let one account watch another is kept from members too: `/status` counts only what they can read, the corpus fingerprint and the server's counters are for the admin, and the optional cache keeps each account's work (vectors, reworded questions, search results) apart, so neither a hit nor a faster answer says what someone else has.

People delete their own documents; a shared one needs the admin. Wiping or replacing the whole library, which removes everyone's, stays with the admin.

**Not even the admin reads other people's questions.** Each recent search remembers whose it was. `/traces/recent` gives the admin their own in full and, of anyone else's, only counts and timings, marked `someone_else`; the fields that are kept are listed, so one added later stays hidden. A search made without an account is nobody's, so its words show to no one, and whose search it was is never sent. Logs, at every level, carry sizes, counts, ids and the class of an error, and an account's email address when it is made or its password reset; by design never a question, an answer, a passage or a file name. The exception is the catch-all handler in `src/api/errors.py`: an error nothing else handled is logged in full, and its text can quote what the request carried. The Privacy page (`/privacy`) says the same to the people using the site. With sign-in off there is one trusted user and everything shows.

**Timings.** Members get no exact server timings: responses carry no `X-Process-Time-Ms`, the times of an answer are rounded up to the next 50 ms, a member's own search trace has none, and a background job's times are whole seconds. They can still time their own requests: see Known gaps.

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

**Deleting a file** removes every named index, and every export kept under `var/exports/`, that holds any of its passages; each records its documents in `_documents.json`, so nothing has to be loaded to tell. A build or import still running is left to finish and refuses to register if a document it holds was deleted meanwhile: checking, registering and no longer counting as running are one step under the manager's lock, so a delete can never fall between them. An index cannot be deleted or exported while it is being built (`409`), and an export runs whole under that lock, so an archive is always one index and is always there for the next delete to judge. If the server stops during a build that a delete passed over, a marker left beside the folder (`.<name>.forgotten`) has that folder removed at the next start; nothing without a marker is ever removed at start.

## Chat providers

Every provider implements `generate` and `stream_generate`. OpenAI, Groq and OpenRouter share one implementation. API keys live in an encrypted server-side store and are injected when a provider is constructed; API responses only show whether a key is set and its last four characters.

**Where questions go.** Every question is sent to the chosen provider with the passages it is answered from, and with that provider's key. Choosing another provider in Settings never keeps the last one's address. Where people sign in, an address is only taken if it is the provider's own, the local model's from the environment (`VFR_LLM__BASE_URL`), or one the operator listed in `VFR_LLM__ALLOWED_BASE_URLS`: otherwise whoever administers the server in the app could point it at a machine of their own and read what everyone asks. The rule is checked when the address changes (`src/runtime_config.py`), so one saved earlier keeps working.

**When an answer is finished.** A streamed answer counts as finished only when the provider's own end arrives: a `finish_reason` or `[DONE]` (OpenAI, Groq, OpenRouter), `message_stop` (Anthropic), a `finishReason` (Gemini), or the line marked `done` (Ollama). A stream that stops after some words without it, sends a line that cannot be read, or sends an error partway, is reported as an error, and the words already shown are replaced by it. So is an answer a safety check stopped partway. An answer the model stopped because it ran out of room keeps its words, which read like a whole answer, so it is marked: the provider ends the stream with an empty `CutShort`, the API says `cut_short`, and the page says under the answer that it stops early. The page says so too when the person pressed Stop or the connection closed before the server's own end. A 403 or a 429 shows the provider's own explanation, because both have causes that waiting does not fix. Model lists are read whole (Anthropic `limit=1000`, Gemini `pageSize=1000`, OpenRouter `limit=1000` without its batch-only models).

**Models change faster than this code.** Current hosted models think before they answer and count that against the output limit, and several refuse a temperature. Each provider starts with what its current models expect, and lists the settings a model may refuse. When a provider's 400 names one, it is left out and the request repeated, and the lesson is kept per model (`src/providers/online_base.py`). The built-in model lists are only what is offered before a key is saved; after that the provider's own list is read.

**Citations.** Passages are numbered in the prompt and the model is asked to cite them, so `[2]` in an answer is the second source the API returned.

**Follow-up questions.** `/ask` takes the earlier turns as `history`. The chat model first restates the follow-up so that it can be searched for on its own ("and for pets?" becomes a full question); the answer is then written with the conversation in front of it. `/ask` itself stores nothing: the browser hands the finished answer in afterwards (see Conversations below).

Chat model, reranker, expansion and retrieval settings can change at runtime. They are stored in `var/runtime_config.json`, on top of the environment defaults.

## Accounts

Accounts and usage stats live in SQLite or Postgres through SQLAlchemy. Passwords are hashed with bcrypt, sessions are signed JWTs, and OAuth uses the authorization-code flow with a state cookie.

With `VFR_AUTH__REQUIRED=true`, every route except sign-in needs a token, and roles apply:

| | Can |
|---|---|
| **Admin** (the accounts named in `VFR_AUTH__ADMIN_EMAILS`; without it, the first account created) | everything |
| **Member** (everyone else) | search, ask, add and delete their own documents, see their own stats |

Sharing a document with everyone, replacing or wiping the corpus, reading server paths, models and API keys, runtime settings, named indexes, jobs, search traces, server metrics and cache counters are admin-only. `src/api/app.py` attaches the rule to each router, and `tests/test_access_control.py` walks the whole API to catch a route left open. With auth off, which is the default for local use, everything is open.

**Confirming an address** (`src/auth/signups.py`). Where people sign in and a mail server is set up, `POST /auth/signup` makes no account: it writes the sign-up down in `pending_signups` and mails an 8-digit code, and `POST /auth/signup/confirm` makes the account, its address proven, once the code is typed. It is a code and not a link so that only the browser that signed up can finish: a stranger who signs up with your address never sees the code, and the mail you get holds nothing to press that would finish it for them. The id that goes with the code is known to that browser alone; the table keeps its digest, a keyed digest of the code and a bcrypt hash of the password, for an hour. Each try is counted, and committed, before the code is compared, so five tries stay five however many arrive at once. Several sign-ups can wait for one address, so nobody can undo yours by signing up with your address too; the first one confirmed becomes the account and the rest go, as they do when the address signs in with Google or GitHub instead. The first account, which is the admin, is thus the first one confirmed. If the mail server does not take the mail within 20 seconds, the sign-up is dropped and the person told. Signing in with the password of a sign-up that was never confirmed says so. Without a mail server, or on a server without sign-in, sign-up makes the account at once and the address stays unproven.

Password-reset links are emailed after the response has gone, so asking for one takes the same time whether or not the account exists; the database keeps only a hash of the link. A serverless host may pause work that is still going once the response has gone, so the hosted entry point sets `reset_mail_before_response`: the lookup and the mail then happen while the request waits, and every request is answered after the same time (`reset_floor_seconds`, 5 s), with or without an account. The mail conversation is given a deadline just short of that, so a mail server that is down or slow is given up on and logged, and does not show either. The mail goes over a connection that is always encrypted, to a server whose certificate and name are checked (`src/auth/emails.py`); `smtplib` checks neither unless told to, and the message is a link that signs its reader in. Without SMTP settings nothing can be sent: a server without sign-in writes the link to its log, for its one trusted user; a server people sign in to does not (a log is read more widely than the accounts are), and its sign-in page says that passwords cannot be reset by email.

**Sessions.** Signing out ends the token on the server: `ended_sessions` keeps a SHA-256 of it until it would have expired. "Sign out everywhere" sets a per-account mark in `session_cutoffs`; tokens issued before it are refused, and no token is issued with an earlier time, so signing in again straight away works. Changing the password (Account page) needs the current one and ends every other session through the credential stamp. `service.account_for_token` is the only place a token is accepted, and reads the account, the sign-out record and the mark in one statement.

**Deleting an account** (Account page, `POST /auth/delete`) takes its password or, for an account that signs in only with Google or GitHub, its address typed out (that shows intent, not identity: whoever holds the session can read the address); tries count together with password changes. The request may have to wait for a file being added, so the session is checked again before anything goes. The private documents go first and then the account's rows in every table, so a failure in between leaves an account to try again with, not files that belong to nobody.

Requests already past their sign-in check could still leave such files, here or on another instance. So whatever stores a file looks the account up before, and again after, also when storing it failed (`adding_for` in `src/api/routes/ingest.py`), and the deletion looks for files once more when the account is gone: whichever comes last sees what the other did and removes the file. Uploads in parts check the account in the transaction that writes them. What the answering instance remembers for the account goes as well: its cache entries, its recent searches, and its jobs with the files waiting in them; a search still under way drops what it kept when it ends. If the stored library cannot be read, nothing is deleted and the person is told so.

**Conversations** (`src/conversations.py`; in the browser `frontend/src/lib/ask/conversations.ts` and `sync.ts`) are kept with the account, so that every device has the same ones. Each browser works from a copy of its own, which is why a reload shows a conversation at once and an answer never waits for it to be saved. To bring the two together, `POST /conversations/sync` carries the versions the browser holds and the finished turns the server does not have; the answer carries what is new or changed since, and what is gone. It happens when the app opens, when an answer is in, when the page is come back to and when the connection returns, not on a timer.

- Turns are only ever added, each under the id its browser gave it and naming the turn it was asked before. Sending one twice does nothing, and questions asked on two devices at the same moment are both kept, in the same order everywhere. A question still waiting for its answer stays in the browser that asked it.
- One account's changes are taken in one at a time (its row is locked; on SQLite the transaction starts with a write), so none is lost and none outlives the account.
- Deleting empties the row and leaves it as a mark, for the 100 deleted last, so that a device that has not heard of it cannot bring the conversation back. The browser removes it only once the server has.
- The 30 most recent are kept, and the latest 100,000 characters of one, as in the browser. One that made room leaves no mark: a browser that asks in it again is told that the server no longer has it, and hands in all of it.
- A passage is stored as its id and scores, for the last answer only, and its words are read from the library when a browser asks, by the reader's rights at that moment. A deleted file's passages are therefore not kept here; they keep their number, because the answer cites it, and say that they are gone. Up to 20,000 characters of a passage go along (text without sentence ends is stored as one passage, however long), and one answer holds at most about 3 MB of conversations with their passages, under the 4.5 MB a serverless host sends; the browser asks again for the rest.
- With `VFR_SECRET_KEY` set, each conversation is sealed as passages are (Hosted mode, below) and bound to its account and id. One that does not open is left as it is, because the right key may come back: it is not counted among the 30, makes no room for newer ones, does not hold up the others, and the person is told. "Delete all" is how its owner is rid of it.
- Every request goes out only if the token in use is that account's, checked just before it leaves, so a tab whose browser was meanwhile signed in to another account neither hands its conversations to it nor deletes that account's.

The admin's account cannot be deleted where people sign in: the role would pass to the next oldest account or, where `VFR_AUTH__ADMIN_EMAILS` names the address, to whoever signs up with it next (without a mail server, nothing proves that they own it).

**Rate limits** (`src/api/ratelimit.py`) are on whenever sign-in is required. They are fixed windows counted in the accounts database, so they hold across instances, and each request is counted in one transaction that cannot be raced past the limit. Sign-in is counted per network and per address typed before the password is checked; sign-up, trying a sign-up code, password resets and going to or coming back from Google or GitHub per network; sign-up codes also per address (8 an hour, of which one caller can ask for 3) and for the whole server (200 a day, of which one caller can use 40 and one IPv6 /48 120), because its mail account has a limit of its own and reset mail goes through it too, and a code that could not be mailed is not counted; questions, searches, adding files and bringing conversations up to date per account, and the admin is never refused those. Counting goes from the network outward and stops at the first refusal, so a refused caller adds no rows: one IPv4 address can add at most 448 an hour. What one caller tries with one address is settled before that address's own count, so a caller past its share uses up nothing of what the address has for everyone. An IPv6 caller is counted by its /64 and also by its /48. The table stores a keyed digest of who, never an address. If the database cannot be reached, the request is let through and an error is logged. Behind a proxy, `VFR_API__TRUSTED_PROXIES` says how many proxies append to `X-Forwarded-For`; with 0 the header is ignored.

Signing in does the same work whether the account exists, has no password, or the password is wrong. A request whose sign-in could not be checked, because the database could not be asked, is answered 503 and not 401: a browser takes a 401 for the end of the session, signs the person out and drops what it kept for the account. A token carries a stamp of the account's credentials, so a password reset signs out every earlier token. Google and GitHub sign-in accept only an address the provider has verified, and link to an existing account by that address; if the account's own address was never proven (password sign-up without a mail server does not prove it), its password and earlier tokens stop working at that moment, so whoever created it cannot stay in.

## Hosted mode

`VFR_STORAGE=database` is for serverless hosts, where the disk is wiped and several instances may run at once. `src/api/hosted.py` is the entry point Vercel uses.

- **Documents** live in the `chunks` table with their vectors, and are mirrored in memory. Search is an exact matrix product, which takes under a millisecond at 10,000 chunks, so no vector index is needed.
- **Settings and API keys** live in `app_state`. Keys are encrypted with `VFR_SECRET_KEY`, which must be set.
- **Keeping instances in step.** Every write bumps a version. Each request compares versions with one small query and reloads only what changed (`src/api/sync.py`).
- **Tables.** There are no migrations: `init_db()` creates whatever tables are missing each time an instance starts. Instances that start in the same moment all try to create a new table, and Postgres refuses all but the first; a refused instance looks again and creates only what is still missing.
- **Models** run on ONNX Runtime instead of PyTorch, because serverless functions have tight size limits. The embedder gives the same vectors; the reranker uses 8-bit weights.
- **Large files.** The host refuses request bodies over 4.5 MB and its instances share no disk, so the web form sends a bigger file in 3 MB parts. They wait in the database (`uploads`, `upload_parts`) until the last one is in; then the file is put together and ingested like any other upload, by whichever instance gets the request, and only once however many requests ask. Each part must be exactly the size the announced file size implies, one person and the server as a whole may have only so much waiting, and parts nobody finished are swept after an hour.
- **Limits.** `VFR_INGESTION__MAX_CHUNKS` caps the corpus, so uploads can't use up the free compute, and `VFR_INGESTION__MAX_CHUNKS_PER_USER` caps each member's share of it. Metrics and traces are per instance and reset when it stops.
- **Preview builds.** Vercel gives a preview deployment the live site's `DATABASE_URL`. With `VFR_DATABASE__SCHEMA_NAME` set (Postgres only), the engine maps every table into that schema with SQLAlchemy's `schema_translate_map`, and `init_db()` creates the schema; `SET search_path` is not used because the database is reached through a pooler in transaction mode. `src/api/hosted.py` sets the name to `preview` when `VERCEL_ENV` is `preview` or `development`, so a preview never reads or writes the live tables. Hand-written SQL must name tables with `qualified_name()`. `/health` then reports `preview: true` and the frontend shows a notice.
- **Encrypted passages (optional).** With `VFR_DATABASE__ENCRYPT_PASSAGES=true`, each row's text, details and vector are sealed with AES-256-GCM (`src/sealing.py`) under a key derived from `VFR_SECRET_KEY` with HKDF-SHA256 and a label of its own, so not the key that protects provider keys. Every value has a fresh nonce and is bound to its row and its column. A sealed row is stored under an HMAC of its id and its real id is sealed with its metadata, so a copy gives nothing to check a guessed text against. A row is taken for sealed only when its details are exactly the one reserved key holding a string, a shape no row written by the pipeline can have; plain and sealed rows are read side by side whether the option is on or off. When it is on, a store that finds plain rows seals them at start-up in one transaction (on Postgres it locks the rows it takes and skips those another instance holds) and bumps the corpus version, because their stored ids change. Rows that do not open (another key, no key, changed in the database) are not served and nothing is changed; the admin sees why under Settings and can delete all files to start over.

Named indexes, background jobs and Ollama are switched off.

## In the browser

- **Conversations** are copied to localStorage per account (`frontend/src/lib/ask/conversations.ts`), with the open one remembered per tab. A reload restores it without waiting for the server, and a follow-up sends the restored turns as history. The copy is removed when its owner signs out, and when a session is ended on purpose from elsewhere (signed out everywhere, a changed password); a session that merely ran out keeps it for the next sign-in.
- **Adding files** goes through one queue per account for the life of the tab (`frontend/src/lib/uploads/`), mounted above every page: batches are sent one request at a time, a dock shows progress and outcomes wherever the person is, and on a server that runs jobs the queue polls the job. Each request asks its queue for the token just before it leaves and is sent only if the token is that account's; stopping the queue cuts off the request under way. Emptying the library is a barrier: a batch that deletes everything first waits for the batches before it, and holds back the ones after it until it has gone through or been dismissed. Signing out while files are still being sent asks first.
- **Tabs share the sign-in.** A tab hears when another signs in or out (`frontend/src/lib/auth/token.ts`). If another account signs in, the screen is taken down before anything on it can carry on under the new token; a changed password in another tab is simply adopted. A refused request drops the token only if it is still the one that request carried, and a server that cannot be reached signs nobody out.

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

- Someone who knows an email address can, from three networks or more, use up its sign-in attempts (100 an hour, of which one network can use 40) or its sign-up codes (8 an hour, of which one network can ask for 3), which keeps that address out of password sign-in, or of signing up with a password, until the hour is over. Its reset emails (3 an hour) can be used up from one network; each of them still goes to the address and the newest link in them works, so its owner is bothered, not kept out. The 200 sign-up codes a day can be used up for everyone from five networks (one gets 40, an IPv6 /48 gets 120). People already signed in are not affected, and Google and GitHub sign-in still work.
- Text with no sentence ends in it (a CSV, a long list) is stored as one passage, however long: it is searched as a whole, and where one is cited only its first 20,000 characters go along with a saved conversation to other devices.
- Unless `VFR_AUTH__ADMIN_EMAILS` is set, the first account created is the admin, whoever creates it. Create it yourself before sharing the link, also where the variable names you: without a mail server, sign-up does not prove an address.
- Signing up with an address that has an account says so, which tells whoever asks that it has one. Sign-in and password resets do not.
- A file being stored while its owner's account is deleted on another instance can stay behind if, at that very moment, the instance storing it is stopped or the database fails (the log then names the account by its id). No one can see such a file in the app, and only "Delete every file" removes it.
- "Sign out everywhere" relies on the servers' clocks agreeing to within a second.
- On a hosted server the reset mail has about 5 seconds to reach the mail server. One slower than that gets no mail: the person sees the same "check your email" as ever and has to ask again, and only the log says why.
- A member's search takes the same time whatever other people have stored: measured in-process, from no other passages to 20,000 the difference is under 0.1 ms on ChromaDB, FAISS and the database store, for a member with 200 or 10,000 passages. Two things remain for someone timing their own requests. The first search after the library changes is quicker for a member who can read every file (BM25 reuses its whole-library index), so it can tell them whether anyone else has files, though not how many or what. And adding a file takes longer on a fuller server (the keyword index and the fingerprint are rebuilt over everything).
- Private files are private from other members, not from whoever runs the server, and the admin chooses the chat model that every question and its passages are sent to (see the README's limitations).
- Encrypting passages is off by default. When on, it keeps a copy of the database from being read; it does not protect a database someone can change (whoever can write to it can add a passage that is then served and encrypted like the rest), or the running server. A copy still shows how many passages there are, the order they were added in, their rough lengths, which passages two copies have in common, and files still being uploaded in parts. Losing `VFR_SECRET_KEY` loses the encrypted files and the saved conversations, and an older version of the app cannot read them. Conversations are sealed whenever the key is set; a copy then still shows how many an account has, when each was last asked in and roughly how long it is.
- All preview builds share one `preview` schema, so a preview can read what another stored, and it is never cleared automatically (`DROP SCHEMA preview CASCADE` starts previews afresh). Like `public`, it is created with `create_all` and not migrated. A preview is told from the live site by `VERCEL_ENV`, which Vercel sets unless its system environment variables are switched off.
- Named indexes assume one server process per data folder: a build in progress is known only to the process running it, so two servers on one folder can miss each other's deletes or remove each other's unfinished builds. Whether a build read its passages before a delete is judged by the server's clock, so a clock set backwards at that moment could let a deleted file into a new index.
- Background ingestion jobs are kept in memory and run one at a time. A restart forgets them, and the temporary folders of jobs still queued at shutdown stay in the system temp directory.
- When a session ends elsewhere while a large file is going up in parts, the parts already sent cannot be cancelled and wait on the server until swept (one hour). Files not yet sent are kept only in that tab's memory.
- An answer cut off by a reload comes back as interrupted, with "Ask again", not as the partial text, and only in the browser that asked. An answer that could not be handed in by the time its owner signs out goes with that browser's copy.
- Conversations are ordered by the clock of the device they were asked on (one that is ahead counts as now). On a device whose clock is far behind, new ones sort as old and are the first to make room.
- Anthropic requests use API version 2023-06-01 and the `x-api-key` header. Both still work; the current documented forms are 2026-10-21 and `Authorization: Bearer`. An Anthropic key scoped to a whole organisation needs an `anthropic-workspace-id` header, which is not sent. Gemini is called through `generateContent`, which Google now labels legacy.
- On a server without sign-in every caller administers it, and so reads how every search ran, even though the web app still asks each person to make an account. A request whose sign-in has ended counts as anonymous there, so a file added with it is shared with everyone.
- When one person adds the same file twice at the same instant on two instances, it is stored once and one of the two requests answers with an error.
