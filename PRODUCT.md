# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**The public** (confirmed). Anyone who wants to see how retrieval-augmented generation works, on their own files: curious people, students, developers. They sign up, load files, ask questions, and can open every step the machine took. They may arrive without the vocabulary; the product teaches it by using it.

**The admin** (from the code). The accounts the operator names in `RAG_AUTH__ADMIN_EMAILS`, or else the first account created. Chooses the chat model, adds provider keys, changes the search settings, sees how searches ran, and can replace or wipe the library. Technical.

## Product Purpose

The RAG Observatory is a study platform for retrieval-augmented generation (confirmed, in the owner's words: "a study platform anyone can load their own files and use the rag platform every step is shown to them if they want to ... we focus a lot on building indexes, users are encouraged to build their own indices and benchmark them, everything is so intuitive and nothing is hidden"). Put files in, ask a question in plain words, get an answer beside the passages it came from, and look inside: every step of adding a file and of answering a question can be opened, and anyone can build vector indexes over their own passages and benchmark them.

It is meant as an intuitive learning guide for people who want to learn RAG (confirmed, in the owner's words: they want to build it "as a intutive learning guide for people wanting to learn RAG"). There are three ways to learn in it: do it on your own files (the rooms), read how each step works (How it works), and read what came out when a question was put to the test (Findings).

People learn here by doing (confirmed, in the owner's words on the name: "more intuitive and illustrative for people to learn from doing stuff in the website"). A person changes a part, a setting or a file and sees what that does, on their own material; a drawing or a live picture goes with an explanation wherever one helps.

Success is that a person who has never heard of retrieval can explain, after an hour, what happened between their question and its answer, and has built and compared two indexes.

**Findings** (confirmed, in the owner's words: "a separate section where we talk about topics like 'What chunking size should you choose? here is my analysis based on the experiments', 'is reciprocal rank fusion actually useful: i removed it and tried retrieval, here is what i found' etc kinda blog posts"). A public section of posts, each one question answered from an experiment run with this product's own pipeline, written in the first person as the owner, with the numbers, the method and where it could be wrong. No result is invented: every number on a post comes from a results file that a script in the repository wrote.

## Positioning

Most tools in this category show an answer and a list of sources, and keep the machine out of sight. This one shows the machine: each step with what went in, what came out, its numbers and the setting that steers it, and an index lab that runs in the person's own browser on their own passages.

## Operating Context

- Signed-out visitors see a public home page that shows the product at work on example data made by the real pipeline. How it works, Findings and Privacy are open to them too. The rooms Files, Ask and Indexes, and the account pages, need an account. Signing up or in leads to the home page as well, which then shows the way to the rooms, unless they were on the way to another page.
- Runs in two forms: hosted on Vercel, or in full on the owner's machine.
- Hosted form: files up to 32 MB (sent in parts), 3,000 passages in total and 1,000 per member, no local chat models, no OCR. First request after a quiet spell takes a few seconds.
- The index lab runs in the browser, for every signed-in person, in both forms: the server sends a person the vectors of the passages they can search, and indexes are built, searched and measured in the tab. The indexes never reach the server; where use is counted, it is told that one was built, its kind, its size and how long that took. On a full server the admin also has the server's own FAISS index tools.
- At the size of one person's library an exact scan is already instant. Indexes are there to learn what they trade; made-up stress data shows what changes at scale. The product says so.
- A question can be followed up. Conversations are saved with the person's account, the 30 most recent, so they are on every device they sign in to; no one else sees them in the app. A browser's copy goes when they sign out.
- Files are added in the background: the form hands them over and a dock shows them being sent and read, wherever the person goes in the app.

## Capabilities and Constraints

- **Files are private.** What someone adds, only they can search, list and delete, the admin of the site included. Nobody can add a file for everyone. The admin's "delete all files" removes their own alone. Where nobody signs in, every file is everyone's. Say who can search a file where people upload and wherever a file is shown.
- **Steps are shown to the person who asked, about what they may read.** The lists of a search, the merge, the second reading, the exact prompt and how the answer ended are theirs to see. Exact stage timings stay with the admin, because on a shared server they hint at how much other people have stored; members see rounded times. Where something is withheld, the page says so and why.
- The admin sees how other people's searches ran, never their questions. But the admin chooses the chat model that every question and its passages are sent to, and whoever runs the server can read the stored files and conversations. Do not promise more privacy than that.
- **The site counts how it is used** (confirmed: usage only, in its own database, with a switch for each account). Which pages and features an account uses, by the hour, with counts and times, kept for 12 months; never the text of a question, an answer or a file, and nothing to another company. On by default. The Dashboard shows the admin totals only, and never a number with fewer than three accounts behind it. The admin page (`/admin`, asked for by the owner on 29 December 2026) shows the admin alone each account's name, address and counts, and exact numbers: never the text of anything, and no activity of an account with counting off. Turning the switch off on the Account page deletes what was counted.
- With sign-in required, sign-in, sign-up, password resets, questions, searches and uploads are limited. A refusal says what to do ("Try again in 12 minutes").
- Answers are plain text with numbered citations: "[2]" is the second passage, shown as a small numbered button that brings that passage into view. Sources arrive first, then the answer streams in.
- On the hosted site, chat works only after the admin has chosen a provider. A full server starts with a local model in Ollama, if that is installed. Search, the steps of a search and the index lab work without one.
- Formats: PDF, DOCX, XLSX, CSV/TSV, JSON, SQLite, Markdown, plain text; images only where OCR is installed.
- Providers: OpenAI, Anthropic, Google Gemini, Groq, OpenRouter; Ollama on the owner's machine.
- Every existing feature must keep working: auth (email, Google, GitHub, reset, sign-up codes), the Account page (change password, sign out everywhere, delete account), chat with streaming and cancel, saved conversations on every device, search, upload and paste, the uploads dock, documents and wipe, personal stats and reset, the counting of use and its switch, metrics, traces, models, retrieval settings, the server's index tools on a full server, cache, status, the Privacy page.

## Brand Commitments

- Light, dark and system themes stay (confirmed).
- **The name is The RAG Observatory.** The owner settled it on 24 December 2026, after two earlier names were dropped. As a title, in the logo and in page titles it is written in full, "The RAG Observatory"; inside a sentence the article is small, "the RAG Observatory". The repository is `rag-observatory`, and the one web address to buy is `ragobservatory.com`. The mark is a crest in coral: an observatory's dome, open towards a star. No earlier name appears anywhere a person reads. Machine names hold no brand: settings are read under `RAG_` and still under the old `VFR_`, the browser's stored keys begin `rag_`. A few old ones stay in the code, because stored data depends on them: the texts the server derives its sealing keys from, the mark on a sealed row, and the name an earlier version stored its library under.
- A first-time visitor must know what this is and how to use it within seconds. Keep text to a minimum: one sentence where three would fit. Detail is there for whoever opens it, never in the way of someone who does not.
- **The look is "The press, in colour"**, chosen by the owner on 25 December 2026 from six looks and two crosses of the two they liked ("it has a clean color design and it attracted me"; "it looks academic"): an old university's press, printing in one warm red. Near-white ivory paper, ink text and ONE colour, coral, for the main action of a page, links, the current item, source numbers, rules and the crest; titles in a serif of one weight (Castoro), everything else in a grotesque (Hanken Grotesk); fine rules in place of boxes; sources set as numbered references; steps as plain numbered lists; one engraved plate where a page opens, the observatory on the home page. Working pages are calm and compact, and Ask is a familiar chat (confirmed: "Yes, like this"). The owner's words for what they want: "academic", "professional", "user friendly and intuitive", "should look like a polished website", "a product 1000s of people use everyday".
- What the owner rejected, and it does not come back: pages of grey boxes where every page looks alike ("cluttered and monotonous"); flat poster blocks with giant type ("too loud", "cheap"); dark hero panels; many colours at once, large coloured fields, bands tinted in several hues and diagrams with many strands (one pale band of the page's own warm tone, as on the chosen home page, is part of the look) ("too busy", "doesn't feel academic"); aurora gradients, glow, gradient text and glass; small labels above headings; grids of icon cards.
- Intuitive, and nothing hidden (confirmed): the same thing is always in the same place, a plain name comes first with its usual term beside it, and settings, models, limits, scores and the prompt are readable by every signed-in person.
- Every room is designed with the same care: a title, one sentence, its actions, then content, and every action gives visible feedback (confirmed: "features are just dropped in" was rejected).

## Evidence on Hand

- Public repository: github.com/Surendra-4/rag-observatory, under the MITNC-1.1 license (source-available, not OSI open source).
- Six Findings posts, each with a results file that a script in `scripts/findings/` wrote, and one table of index benchmarks from June 2026 in README.md.
- No customers, testimonials, press, usage numbers or pricing exist. Do not invent any. The service costs nothing to sign up for; do not promise it always will.
- The worked example is made by the real pipeline from three public-domain texts and a table written for it, and is labelled as an example. Its answers are written by hand.

## Product Principles

1. A plain product first: add a file, ask, get an answer beside its sources. Nobody needs the vocabulary to use it.
2. Every step can be opened: what went in, what came out, the numbers, the setting that steers it. Closed until asked for, one press away, always in the same place.
3. Nothing is hidden. Where the server withholds something to protect someone else, the page says so and why.
4. Indexes are a main room: everyone can build, benchmark and compare them, and is nudged to try.
5. Teach by naming: the plain name first, the usual term beside it.
6. The source is as important as the answer. Never show one without a way to the other.

## Accessibility & Inclusion

Keyboard use throughout, WCAG AA contrast in both themes, reduced motion respected, right-to-left text in answers and passages (existing behaviour). Charts and the map never rely on colour alone and always have a text alternative.
