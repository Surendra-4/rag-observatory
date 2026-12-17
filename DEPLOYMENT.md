# Deployment

The ML stack needs about 1 GB of RAM, more than free cloud tiers offer. This guide runs the backend on your own machine behind a free tunnel and hosts only the frontend:

| Part | Where |
|---|---|
| Frontend | [Vercel](https://vercel.com), free tier |
| Backend | your machine, through an [ngrok](https://ngrok.com) static domain |
| Accounts database | local SQLite, or free Postgres from [Neon](https://neon.tech) / [Supabase](https://supabase.com) |

> **Create your own account first.** The first account becomes the admin, so sign up before you share the link. After that anyone can register as a member: they can search and ask questions, and add documents to the shared corpus, but not change or wipe anything. There is no rate limiting, so questions from members can run up the bill on a hosted chat model.

## 1. Configure the backend

```bash
cp .env.production.example .env
```

Fill in `.env`; the comments there explain each value. The backend refuses to start until `VFR_AUTH__JWT_SECRET` is a private random value. You will have the two URLs after steps 2 and 3.

## 2. Start the backend and tunnel

Claim your free static domain at **dashboard.ngrok.com ▸ Domains**, then:

```bash
brew install ngrok
ngrok config add-authtoken YOUR_TOKEN
ngrok http 8000 --url=https://your-name.ngrok-free.app
```

Set `VFR_AUTH__PUBLIC_BASE_URL` to that URL and start the backend in another terminal:

```bash
python -m src.api
curl https://your-name.ngrok-free.app/health
```

On macOS, `caffeinate -s python -m src.api` stops the machine sleeping.

**Without an ngrok account**, `cloudflared tunnel --url http://localhost:8000` works too, but its URL changes on every run. You then have to update `VFR_AUTH__PUBLIC_BASE_URL`, the Vercel variable and any OAuth redirect URIs each time.

## 3. Deploy the frontend

1. In Vercel, import the repo and set **Root Directory** to `frontend`.
2. Add `NEXT_PUBLIC_API_BASE_URL` with your tunnel URL, then deploy.
3. Put the resulting Vercel URL in `VFR_AUTH__FRONTEND_URL` and `VFR_API__CORS_ORIGINS`, and restart the backend.

`NEXT_PUBLIC_*` values are baked in at build time, so changing one needs a redeploy.

## 4. Optional: Google and GitHub sign-in

Create an OAuth app with the provider, using this callback URL:

```
https://your-name.ngrok-free.app/api/v1/auth/google/callback
https://your-name.ngrok-free.app/api/v1/auth/github/callback
```

Add the client ID and secret to `.env` and restart. The buttons appear on the login page once a provider is configured.

## 5. Choose a chat model

Run `ollama pull llama3.2` and pick it in **Settings**, or paste a hosted provider's API key there.

## Troubleshooting

| Symptom | Fix |
|---|---|
| CORS error in the browser | `VFR_API__CORS_ORIGINS` must be a JSON array holding the exact Vercel origin, without a trailing slash |
| `redirect_uri_mismatch` | The registered callback must match `VFR_AUTH__PUBLIC_BASE_URL` exactly |
| `curl` returns an ngrok HTML page | Add `-H "ngrok-skip-browser-warning: 1"` (the frontend already does) |
| Login works, then calls return 401 | Check `NEXT_PUBLIC_API_BASE_URL` and redeploy the frontend |
| Database SSL errors | Keep `?sslmode=require`; a paused Neon project wakes on the next connection |
| Search is empty after a restart | Expected: re-ingest your documents |
