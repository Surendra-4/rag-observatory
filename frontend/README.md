# The RAG Observatory frontend

Next.js 16 (App Router), React 19, TypeScript and Tailwind. No UI kit and no state library. Needs Node 20.19 or newer.

```bash
cp .env.example .env.local
npm install
npm run dev          # http://localhost:3000
npm run typecheck
npm test
npm run build        # OUTPUT=export npm run build for a static export
```

The backend URL comes from `NEXT_PUBLIC_API_BASE_URL`. The Privacy page shows `NEXT_PUBLIC_CONTACT_EMAIL` as the contact if it is set when the site is built, and otherwise says to ask whoever runs the site. To point a deployed build at another backend without rebuilding, use **Settings → Server**, or run this in the browser console:

```js
localStorage.vfr_api_base_url = "https://your-backend"
```

```
src/
  app/          public home page, sign-in pages and privacy page, and the app: ask, library (Files), indexes, dashboard, settings, account
  components/
  lib/
    example.ts  the examples on the home page
    ask/        AskContext: one question, "Look in" choice and answer shared by every search bar;
                conversations.ts keeps conversations in the browser, per account
    uploads/    the queue that adds files in the background, shown by the dock on every signed-in page
    api/        typed client, one module per resource; types.ts mirrors the backend schemas
    auth/       token storage (shared between tabs) and session context
    hooks/      streaming answers, polling, job progress, theme
```

`AppFrame` sends signed-out visitors to `/login` from every page except the home page, the sign-in pages and `/privacy`. Addresses from before the redesign (`/search`, `/ingest`, `/documents`, `/activity`, `/traces`) redirect to the new ones. `/indexes` and `/settings` are for the admin; on the hosted server the index lab explains that it needs the full version. User content is rendered with `dir="auto"`, so right-to-left text displays correctly.

## Design

[`DESIGN.md`](../DESIGN.md) describes the look and the reasons for it; the colours live in `src/app/globals.css`. Three rules matter most:

- **Say less.** One sentence where three would fit. Scores, ranks and other passages stay closed until someone asks.
- **One orange thing per screen.** Orange is the Ask button. Every other button is black or outlined.
- **Peach means evidence.** It marks the sentence in a source that supports the answer, and nothing else.

Every app page is built from `src/components/ui/Page.tsx` (`PageHeader`, `Panel`, `Stat`, `EmptyState`, `DataTable`), with `Sheet` for side panels and `useToast()` for confirmations.

The sentence marked in a source is chosen in the browser by shared words (`src/lib/utils/evidence.ts`), and is left unmarked when the match is weak.
