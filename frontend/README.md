# VectorFlow-RAG frontend

Next.js 14 (App Router), TypeScript and Tailwind. No UI kit and no state library.

```bash
cp .env.example .env.local
npm install
npm run dev          # http://localhost:3000
npm run typecheck
npm test
npm run build        # OUTPUT=export npm run build for a static export
```

The backend URL comes from `NEXT_PUBLIC_API_BASE_URL`. To point a deployed build at another backend without rebuilding, use the override in **Settings**, or run this in the browser console:

```js
localStorage.vfr_api_base_url = "https://your-backend"
```

```
src/
  app/          pages: chat, search, ingest, documents, dashboard, traces, settings, auth
  components/
  lib/
    api/        typed client, one module per resource; types.ts mirrors the backend schemas
    auth/       token storage and session context
    hooks/      streaming answers, polling, job progress, theme
```

`AppFrame` redirects signed-out visitors to `/login`. User content is rendered with `dir="auto"`, so right-to-left text displays correctly.
