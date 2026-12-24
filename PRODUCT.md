# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**The public** (confirmed). Strangers who open the link, decide whether to sign up, and then use it as a product with their own documents and questions. They have not read about retrieval and should not need to.

**The admin** (from the code). The accounts the operator names in `VFR_AUTH__ADMIN_EMAILS`, or else the first account created. Chooses the chat model, adds provider keys, tunes retrieval, sees how searches ran, and can replace or wipe the library. Technical.

## Product Purpose

Put documents in, ask a question in plain words, and get an answer shown beside the exact passages it was drawn from. Success is that a reader can check an answer against its source without leaving the page.

## Positioning

Every question is searched two ways at once: by the words it uses (BM25) and by what it means (vector search). The two rankings are merged by rank alone (Reciprocal Rank Fusion), and each passage keeps both ranks on show, so a reader can see *why* it was picked. Most tools in this category show a list of sources; this one shows how each source got there.

## Operating Context

- Signed-out visitors see a public home page (confirmed, new). Everything else needs an account.
- Runs in two forms: hosted on Vercel, or in full on the owner's machine.
- Hosted form: files up to 32 MB (sent in parts), 3,000 passages in total and 1,000 per member, no local models, no index lab, no OCR. First request after a quiet spell takes a few seconds.
- A question can be followed up. Conversations are saved with the person's account, the 30 most recent, so they are on every device they sign in to; no one else sees them in the app. A browser's copy goes when they sign out.
- Files are added in the background: the form hands them over and a dock shows them being sent and read, wherever the person goes in the app.

## Capabilities and Constraints

- **Files are private.** What someone adds, only they can search, list and delete. The admin can share a file with everyone, and can wipe the whole server (other people's files included) but cannot read them. Files added before this existed are shared. Say who can search a file where people upload and wherever a file is shown.
- The admin sees how other people's searches ran, never their questions. But the admin chooses the chat model that every question and its passages are sent to, and whoever runs the server can read the stored files and conversations. Do not promise more privacy than that.
- With sign-in required, sign-in, sign-up, password resets, questions, searches and uploads are limited. A refusal says what to do ("Try again in 12 minutes").
- Answers are plain text with numbered citations: "[2]" is the second passage, shown as a small numbered button that brings that passage into view. Sources arrive first, then the answer streams in.
- Chat works only after the admin has chosen a provider. Search works without one.
- Formats: PDF, DOCX, XLSX, CSV/TSV, JSON, SQLite, Markdown, plain text; images only where OCR is installed.
- Providers: OpenAI, Anthropic, Google Gemini, Groq, OpenRouter; Ollama on the owner's machine.
- Per passage, the API returns: text, document name, page, chunk number, vector rank, BM25 rank, fused score, optional rerank score.
- Every existing feature must keep working: auth (email, Google, GitHub, reset), the Account page (change password, sign out everywhere), chat with streaming and cancel, saved conversations, search, upload and paste, the uploads dock, documents and wipe, personal stats and reset, metrics, traces, models, retrieval settings, index lab, cache, status.

## Brand Commitments

- Light, dark and system themes stay (confirmed).
- The name is The RAG Observatory since 24 December 2026 (confirmed). As a title, in the logo and in page titles it is written in full, "The RAG Observatory"; inside a sentence the article is small, "the RAG Observatory". The mark is an observatory on the orange tile: a white dome stands open towards a star, over a house with a door. Names only machines read (the `VFR_` settings, the keys the browser stores, the name the library is stored under, the labels the server seals passages with) keep their earlier form in this version, so nothing stored is lost and nobody is signed out. The page structure is free to change (confirmed).
- A first-time visitor must know what this is and how to use it within seconds. Keep text to a minimum: one sentence where three would fit, and detail only when asked for.
- The owner wants it to look like "a product 1000s of people use everyday": bright, soft, rounded and friendly, in the family of Notion and Airbnb (confirmed). Do not bring back earlier looks: aurora gradients, glow, gradient text, glass, constellation lines, the dark-green "reading room", small labels above headings, grids of icon cards.
- Admin features are designed with the same care as the public ones: every page has a title, one sentence, its actions, then panels, and every action gives visible feedback (confirmed: "features are just dropped in" was rejected).

## Evidence on Hand

- Public repository: github.com/Surendra-4/rag-observatory, MIT licensed.
- Measured retrieval benchmarks in README.md.
- No customers, testimonials, press, usage numbers or pricing exist. Do not invent any. The service costs nothing to sign up for; do not promise it always will.
- Worked examples may be authored from public-domain text and must be labelled as examples.

## Product Principles

1. The source is as important as the answer. Never show one without a way to the other.
2. Show the line that answers the question. How it was found, and every number, is one press away.
3. Say what is shared, limited or missing at the moment it matters.
4. Asking and adding come first. Operating the machine (indexes, dashboard, settings) lives on its own pages.

## Accessibility & Inclusion

Keyboard use throughout, WCAG AA contrast in both themes, reduced motion respected, right-to-left text in answers and passages (existing behaviour).
