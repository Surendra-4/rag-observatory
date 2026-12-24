# Deployment

There are two ways to put the RAG Observatory online. Both are free.

| | [Vercel](#vercel) | [Your own machine](#your-own-machine) |
|---|---|---|
| Stays up when your computer is off | yes | no |
| Features | no index lab, background jobs, Ollama, OCR or multilingual profiles | everything |
| Documents | kept in Postgres | re-ingested after a restart |

**Create your own account first, whichever you choose.** The first account becomes the admin, so sign up before you share the link. To name the admin instead, set `VFR_AUTH__ADMIN_EMAILS` to your address (several: separated by commas), and still create that account yourself straight away: without a mail server, signing up does not prove an address. After that anyone can register as a member: they can search, ask questions, and add files that only they can search, but not change settings or wipe anything.

**What a member can cost you.** Each account may ask 20 questions a minute and 300 a day (`VFR_LIMITS__QUESTIONS`, `VFR_LIMITS__QUESTIONS_PER_DAY`), and sign-ups are limited to 10 an hour per network, so nobody can run up an unlimited bill on a hosted chat model. With a mail server, the whole site sends at most 200 sign-up codes a day (`VFR_LIMITS__SIGN_UP_CODES_PER_DAY`), to stay within what a mail account may send. [`.env.example`](.env.example) lists every limit.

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

Keep `VFR_SECRET_KEY` safe: if it changes, saved provider keys have to be entered again, and conversations saved until then cannot be opened unless the old key comes back.

Optional variables:

| Name | Value |
|---|---|
| `VFR_AUTH__ADMIN_EMAILS` | your email address; several separated by commas |
| `VFR_AUTH__SMTP_HOST`, `…_PORT`, `…_USER`, `…_PASSWORD`, `…_FROM` | a mail server, so that new accounts confirm their address and forgotten passwords can be reset by email (below). Without one anyone can sign up with an address that is not theirs, the sign-in page says that passwords cannot be reset, and nothing is written to the log |
| `VFR_AUTH__GOOGLE_CLIENT_ID`, `…_GOOGLE_CLIENT_SECRET`, `VFR_AUTH__GITHUB_CLIENT_ID`, `…_GITHUB_CLIENT_SECRET` | an OAuth app from that provider (below). Its button appears on the sign-in page once both of its values are set |
| `VFR_DATABASE__ENCRYPT_PASSAGES` | `true` to encrypt the files people add (below) |
| `VFR_LLM__ALLOWED_BASE_URLS` | a JSON list of other addresses the chat model may be pointed at from Settings (a proxy of yours). Without it only each provider's own address is taken |
| `NEXT_PUBLIC_CONTACT_EMAIL` | the address the Privacy page (`/privacy`) gives for questions. Without it the page tells people to ask whoever runs the site. It is read when the site is built, so redeploy after changing it |

**Encrypting the files people add.** Set `VFR_DATABASE__ENCRYPT_PASSAGES=true` and redeploy. Files already stored are encrypted when the server starts, and Settings shows whether all of them are. From then on they can only be read with `VFR_SECRET_KEY`: if it changes or is lost the server starts but serves no files until the old key is back, and the only other way out is to delete all files. Back the key up with the database, and do not roll back to an older version while encrypted files are stored. This keeps a copy of the database (a backup, a leaked connection string, a database branch) from being read; it does not hide anything from you, who hold the key. Turning it off later stores new files unencrypted and still reads the encrypted ones.

**Emails.** With a mail server set, signing up sends an 8-digit code to the address and makes the account once it is typed; accounts that exist already carry on as they are. Any mail server that takes a login works: set its host, port 587 or 465, the login, and the address the mail should come from. The connection is always encrypted and the server's certificate is checked; a server that offers no encryption is sent nothing. With Gmail that is `smtp.gmail.com`, `587`, the Gmail address, and an [app password](https://myaccount.google.com/apppasswords) (not the account's own password; the account needs 2-Step Verification), and the mail comes from that address. Redeploy after adding the variables, then sign up once yourself: if the mail settings are wrong, nobody can. Here mail is sent before the request is answered, because work still going when a response has gone may be paused and never finish. So that a reset request does not show whether an address has an account, every one that is not refused is answered after the same 5 seconds (`VFR_AUTH__RESET_FLOOR_SECONDS`), whether or not there was a mail to send and however the mail server behaved. The mail server has that long to take the mail: one that has not by then is given up on, and the log says so.

**Google and GitHub sign-in.** Create an OAuth app with the provider and give it these callback addresses, then add its client ID and secret as the variables above and redeploy:

```
https://your-site.vercel.app/api/v1/auth/google/callback
https://your-site.vercel.app/api/v1/auth/github/callback
```

Google: in the Cloud console, an OAuth client of type "Web application" with that callback as an authorised redirect URI; it asks only for the address and name (`openid email profile`). Google's sign-in screen wants a privacy policy on your own site: give it `https://your-site.vercel.app/privacy`. GitHub: under Settings ▸ Developer settings ▸ OAuth Apps, with your site's address as the homepage; it reads the account's verified addresses (`read:user user:email`). Only an address the provider has verified is accepted.

**Preview builds.** Vercel gives the preview deployment of every branch the live `DATABASE_URL`. The app keeps a preview's accounts and files in a separate Postgres schema, `preview` (set when `VERCEL_ENV` is `preview` or `development`; a `VFR_DATABASE__SCHEMA_NAME` variable overrides it), so a preview never reads or writes the live site's data, and says "Preview build" on screen. All previews share that one schema; to start them afresh run `DROP SCHEMA preview CASCADE;` and the next preview recreates it. The database role needs permission to create a schema, which Neon's does. A preview's `/health` shows `"preview": true`.

**Limits and the caller's address.** The hosted entry point sets `VFR_API__TRUSTED_PROXIES=1`, because Vercel puts the caller's address in `X-Forwarded-For`. After the first sign-in the log says "Rate limits take the caller's address from X-Forwarded-For … looked public": if it says "private", every visitor is being counted as one.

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

Behind ngrok or cloudflared, keep `VFR_API__TRUSTED_PROXIES=1` (it is in the example file). Otherwise every visitor looks like the tunnel, and they all share one allowance of sign-ups and sign-ins. After the first sign-in the log line "Rate limits take the caller's address from …" should say X-Forwarded-For and "looked public".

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
2. Add `NEXT_PUBLIC_API_BASE_URL` with your tunnel URL, and `NEXT_PUBLIC_CONTACT_EMAIL` if the Privacy page should give an address (see the Vercel section), then deploy.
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
| "Too many sign-in attempts" (or sign-ups, questions, files) | A limit was reached; the message says when to try again. If it happens to everyone at once behind a proxy, `VFR_API__TRUSTED_PROXIES` is wrong (see above) |
| The sign-in page says passwords can't be reset by email | No mail server is set (`VFR_AUTH__SMTP_*`). Someone still signed in can change theirs under Account |
| A mail server is set but no email arrives, or signing up says the code could not be sent | The log line "Password-reset email could not be sent (…)" or "Sign-up code could not be sent (…)" names why. `SMTPAuthenticationError`: a wrong login (Gmail wants an app password). `SSLCertVerificationError`: a certificate that is not trusted, or is for another name. `SMTPNotSupportedError`: the server offers no encryption on that port, or takes no login there. `SSLError`: port 465 is set but the server does not speak TLS on it (try 587). `SMTPServerDisconnected` or `TimeoutError`: a wrong host or port (a port that expects TLS from the first byte has to be 465), or a server too slow (a reset has 5 seconds, a sign-up 20). Also look in the spam folder |
| A preview build shows none of the live site's accounts or files | Intended: previews keep their own data (see "Preview builds") |
| Settings refuses a chat model's address | Where people sign in, only each provider's own address is taken, plus those in `VFR_LLM__ALLOWED_BASE_URLS` |
| A tool reads the `X-Process-Time-Ms` header | Responses no longer carry it. Request times are in the log (`elapsed_ms`) and at `/api/v1/metrics/prometheus` |
