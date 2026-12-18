# Deployment

There are two ways to put VectorFlow-RAG online. Both are free.

| | [Vercel](#vercel) | [Your own machine](#your-own-machine) |
|---|---|---|
| Stays up when your computer is off | yes | no |
| Features | no index lab, Ollama, OCR or multilingual profiles | everything |
| Documents | kept in Postgres | re-ingested after a restart |

**Create your own account first, whichever you choose.** The first account becomes the admin, so sign up before you share the link. After that anyone can register as a member: they can search and ask questions, and add documents to the shared corpus, but not change or wipe anything. There is no rate limiting, so questions from members can run up the bill on a hosted chat model.

## Vercel

`vercel.json` deploys the frontend and backend as one project on one address.

1. Import the repo in Vercel and leave **Root Directory** empty.
2. In **Storage**, create a **Neon** database and connect it to the project. That sets `DATABASE_URL`.
3. Add these environment variables:

   | Name | Value |
   |---|---|
   | `VFR_AUTH__JWT_SECRET` | `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
   | `VFR_SECRET_KEY` | `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"` |
   | `VFR_AUTH__FRONTEND_URL` and `VFR_AUTH__PUBLIC_BASE_URL` | your site's address |

4. Deploy, sign up, then choose a chat provider in **Settings**.

Keep `VFR_SECRET_KEY` safe: if it changes, saved provider keys have to be entered again.

**Limits of the free plan.** A file can be up to 32 MB (`VFR_INGESTION__MAX_UPLOAD_BYTES`): Vercel refuses requests over 4.5 MB, so the web form sends a larger file in parts. The server holds 3,000 passages in all, about 1.5 million characters (`VFR_INGESTION__MAX_CHUNKS`), and 1,000 per member (`VFR_INGESTION__MAX_CHUNKS_PER_USER`). The first visit after a quiet spell takes a few seconds longer. Vercel includes 4 hours of compute a month and can pause the project if you go over.

## Your own machine

The ML stack needs about 1 GB of RAM, more than free cloud tiers offer. This setup runs the backend on your own machine behind a free tunnel and hosts only the frontend:

| Part | Where |
|---|---|
| Frontend | [Vercel](https://vercel.com), free tier |
| Backend | your machine, through an [ngrok](https://ngrok.com) static domain |
| Accounts database | local SQLite, or free Postgres from [Neon](https://neon.tech) / [Supabase](https://supabase.com) |

### 1. Configure the backend

```bash
cp .env.production.example .env
```

Fill in `.env`; the comments there explain each value. The backend refuses to start until `VFR_AUTH__JWT_SECRET` is a private random value. You will have the two URLs after steps 2 and 3.

### 2. Start the backend and tunnel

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

### 3. Deploy the frontend

1. In Vercel, import the repo and set **Root Directory** to `frontend`.
2. Add `NEXT_PUBLIC_API_BASE_URL` with your tunnel URL, then deploy.
3. Put the resulting Vercel URL in `VFR_AUTH__FRONTEND_URL` and `VFR_API__CORS_ORIGINS`, and restart the backend.

`NEXT_PUBLIC_*` values are baked in at build time, so changing one needs a redeploy.

### 4. Optional: Google and GitHub sign-in

Create an OAuth app with the provider, using this callback URL:

```
https://your-name.ngrok-free.app/api/v1/auth/google/callback
https://your-name.ngrok-free.app/api/v1/auth/github/callback
```

Add the client ID and secret to `.env` and restart. The buttons appear on the login page once a provider is configured.

### 5. Choose a chat model

Run `ollama pull llama3.2` and pick it in **Settings**, or paste a hosted provider's API key there.

### Troubleshooting

| Symptom | Fix |
|---|---|
| CORS error in the browser | `VFR_API__CORS_ORIGINS` must be a JSON array holding the exact Vercel origin, without a trailing slash |
| `redirect_uri_mismatch` | The registered callback must match `VFR_AUTH__PUBLIC_BASE_URL` exactly |
| `curl` returns an ngrok HTML page | Add `-H "ngrok-skip-browser-warning: 1"` (the frontend already does) |
| Login works, then calls return 401 | Check `NEXT_PUBLIC_API_BASE_URL` and redeploy the frontend |
| Database SSL errors | Keep `?sslmode=require`; a paused Neon project wakes on the next connection |
| The Files page says the stored files could not be opened | The admin sees the reason there. Fix it and restart, or delete all files and add them again |
| Everyone is signed out after an update | Expected once: a session now ends when its password changes, and sessions from before that rule are not accepted. Sign in again |
| A member sees no server figures on the dashboard | Intended: counters that add up everyone's activity are for the admin |
