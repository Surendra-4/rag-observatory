# The RAG Observatory frontend

The site of [the RAG Observatory](../README.md): the rooms where people add files, ask, build indexes and read how it all works. The server it talks to is in `../src`, and has to run for anything beyond the public pages.

Next.js 16 (App Router), React 19, TypeScript and Tailwind. No UI kit from outside, no state library and no chart library. Needs Node 20.19 or newer.

```bash
cp .env.example .env.local
npm install
npm run dev          # http://localhost:3000
npm run typecheck
npm test             # one part of it: npx vitest run tests/unit/lab
npm run build
```

`OUTPUT=export npm run build` writes a static export to `out/`. That is not the whole site: a file's own page (`/files/[id]`) does not open in it, because its address exists only once someone has files. The redirects and security headers in `next.config.ts` are left out too; the web server that hands out the export has to send them.

Next.js 16 differs from what most guides describe. Its own documentation comes with it, in `node_modules/next/dist/docs/`: read there about a feature before using it.

The backend URL comes from `NEXT_PUBLIC_API_BASE_URL`; `/` means the same site. The Privacy page shows `NEXT_PUBLIC_CONTACT_EMAIL` as the contact if it is set when the site is built, and otherwise says to ask whoever runs the site. To point a browser at another backend without rebuilding, the admin uses **Settings → Server**. Anyone can do the same in the browser console:

```js
localStorage.rag_api_base_url = "https://your-backend"
```

## Rooms

| Page | What it is for |
|---|---|
| `/files` | A person's files. Each opens to its own page, `/files/[id]`, with what happened to it: read, cut, turned into vectors, stored. |
| `/ask` | A chat about one's own files: the conversations at the left, each answer with its sources under it, and at the right those sources in full and the steps that made the answer. |
| `/indexes` | Building vector indexes over one's own passages and finding out what each one trades. On a full server the admin's FAISS indexes are here too. |
| `/build` | Only on a server with pipelines: every stage of a pipeline of one's own, tried on one's files. |
| `/evaluate` | Only on a server with pipelines: test questions of one's own, and what a pipeline finds and takes on them. |
| `/p` | Only on a server with pipelines: a pipeline that somebody shared as a link, which holds all of it. |
| `/learn` | How it works: a course in thirteen chapters at `/learn/[slug]`. The first page has its contents, then the steps, the kinds of index and the experiments, each with the way to its chapter. All terms are at `/learn/glossary`. Open to visitors too. |
| `/findings` | Questions put to the test, each with its answer, its numbers and how they were measured, at `/findings/[slug]`. Open to visitors too. |
| `/account`, `/dashboard`, `/settings` | In the account menu. Everyone reads on Settings how the server is set up; the admin changes it there. |
| `/`, `/login`, `/signup`, `/reset`, `/auth/callback`, `/privacy` | Open to visitors. |

`src/components/layout/rooms.ts` lists the rooms and says who may open which page. Build and Evaluate are there once the server has said that it has pipelines (`RAG_PIPELINES__ENABLED`). Without them the two addresses have no page: a site that is built together with its server, as `vercel.json` does it, knows it (`next.config.ts`), and any other finds out in the browser (`OnlyWithPipelines`). `AppFrame` puts the same header over every page, and sends signed-out visitors to `/login`, and back to the page they wanted once they are in. Whoever signs in without being on the way to a page lands on the home page (`AFTER_SIGN_IN` in `src/lib/utils/paths.ts`). Addresses from earlier versions (`/library`, `/search`, `/ingest`, `/documents`, `/activity`, `/traces`) redirect to the new ones, in `next.config.ts`.

## Folders

```
src/
  app/            one folder per page; globals.css holds the colours
  components/
    ui/           the kit every page is built from
    charts/       bars, ranks, scatter and vector strips, drawn as SVG and HTML, and the marks of the kinds of index
    plates/       the engravings that open the home page and the rooms
    lab/          PassageMap: passages as dots, with a question or the inside of an index
    indexes/      the Indexes room; lab/room.tsx holds what a person built in this tab
    layout/       header, account menu, AppFrame
    ...           one folder for each other room or page
  content/        example/: the worked example, written by scripts/build_example.py: do not edit
                  library.json and questions.json by hand (its vectors are in public/example/);
                  findings/: the posts and their results, listed in index.ts
  lib/
    lab/          the index lab: recipes and their parts, workers, benchmark, map, made-up vectors
    learn/        the words that explain steps, indexes, settings and terms, and what was measured
    ask/          AskContext: one question, its "Look in" choice, answer and steps, shared by Ask and
                  the question in the header; conversations.ts and sync.ts keep conversations per account
    uploads/      the queue that adds files in the background, shown by the dock on every signed-in page
    api/          typed client, one module per resource; types.ts mirrors the backend schemas,
                  steps.ts, study.ts and lab.ts the endpoints for looking inside
    auth/         token storage (shared between tabs) and session context
    hooks/        streaming answers, the lab's vectors, passages, cut previews, setup, polling, theme
    example/      the types of the worked example
    findings/     what a post and its results file may hold, and what checks and prints their numbers
    usage.ts      counting how the site is used; usageWords.ts and usageTold.ts belong to it
    going.ts      whether the next page is on its way, told by src/instrumentation-client.ts and shown by layout/Going
    carryOver.ts  gives what a browser stored under earlier names today's; to be deleted in December 2027
    utils/
tests/            components/ tests what is drawn, unit/ the code and hooks behind it;
                  setup/ holds stand-in servers and other helpers
```

**The kit** (`components/ui/`). A page starts with `PageHeader`; `Section`, `Panel`, `Stat`, `EmptyState`, `DataTable` and `Note` make up the rest. `Figure` gives a chart its number and its caption, `Reference` sets a source like one in a paper. `Thread` is a numbered list of steps that open in place, and shows both what happened to a file and how an answer was made. `Term` puts the usual term beside a plain name, and pressing it explains it. `Sheet` is for side panels, `Popover` for small ones, `useToast()` for confirmations. `WhenNear` leaves a heavy part of a page, such as a chart, as the server sent it until the reader is near.

**For everyone.** The widths at which the layout changes are in rem, never in pixels: whoever sets larger letters in the browser gets the layout for as many letters as fit (`tests/unit/breakpoints.test.ts`). `tests/setup/accessible.ts` holds a page to those rules of WCAG 2.2 A and AA that a program can tell without drawing it; a test of a new page calls it. What changes on the page is told to a screen reader once: a region that grows word by word, as an answer does, has its words in a log beside it (`components/ask/Heard.tsx`).

**The lab** (`lib/lab/`). Pages build, search and measure through `client.ts`: `createLab()` does the work in Web Workers. `recipes.ts` lists the fourteen kinds of index by family (`FAMILIES`), with the settings to suggest for them. `types.ts` is the contract a recipe keeps, `flat.ts` the shortest example of one. Eight kinds are put together from parts: `parts.ts` is the contract a part keeps, `parts/` holds them, `compose.ts` is the engine, and `custom.ts` makes the recipes, "Your own" among them. What the parts do is in [the architecture notes](../docs/ARCHITECTURE.md#the-index-lab). The library is plain TypeScript and can be tested without a browser. The vectors from `useLabVectors()` are shared by every page: read them, never write to them.

**Words** (`lib/learn/`). Explanations of steps, settings and terms come from here, so that a thing is explained the same way everywhere. A number with "in our test" beside it was measured. All of those stand in `measured.ts`, whose head says how; after a change to the lab they have to be measured again.

**Findings** (`content/findings/`). A post is two files: `<slug>.json`, the results that a script in [`scripts/findings/`](../scripts/findings/README.md) wrote, and `<slug>.ts`, the text. The text names its numbers instead of typing them, as in `{recall:share}`, and `lib/findings/` looks them up, checks them and prints them. Where a term first stands it leads to the glossary, as in `[BM25](bm25)`. A test fails when a number is typed by hand, when a fact or a chart is missing, or when a post is not listed in `index.ts`. Claims made in words, such as "most" or "clearly", slip past that, so each post has a test of its own that holds them to its results.

**Counting** (`lib/usage.ts`). `count()` tells the server that something was done, with a name and a word from fixed lists and never a text. It sends nothing unless the server says that it counts and the account has it on, and nothing on a page waits for it. What is counted has to be on the Privacy page (`usageWords.ts`) and in the server's own list; see [the architecture notes](../docs/ARCHITECTURE.md#counting-how-the-site-is-used).

User content is rendered with `dir="auto"`, so right-to-left text displays correctly.

## Design

[`DESIGN.md`](../DESIGN.md) describes the look and the reasons for it. These rules matter most:

- **Say less.** One sentence where three would fit.
- **Every step can be opened.** Closed until someone asks, one press away, always in the same place. Where the server holds something back, the page says so and why.
- **Two names.** The plain name first, its usual term beside it: "Word search", BM25.
- **One colour.** Coral is the one main action of a page, links, what is current or chosen, the numbers of sources, and the one thing a figure is about. Every other button is outlined or plain, and wine red is for errors and for what deletes or ends something.
- **A fine rule instead of a box.** Lists, tables, settings and steps stand between hairlines. Only what floats is a card.
- **The pale tint means evidence.** It marks the sentence in a source that supports the answer, and the passages in the prompt.

The sentence marked in a source is chosen in the browser by shared words (`src/lib/utils/evidence.ts`), and is left unmarked when the match is weak.
