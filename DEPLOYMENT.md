# Deployment

There are two ways to put the RAG Observatory online. Both can be done on free plans; a hosted chat model may cost money.

| | [Vercel](#vercel) | [Your own machine](#your-own-machine) |
|---|---|---|
| Stays up when your computer is off | yes | no |
| Features | everything but FAISS indexes on the server, background jobs, Ollama, OCR and the multilingual profiles | everything |
| Documents | kept in Postgres | kept on your disk, in `indices/` |

**Create your own account first, whichever you choose.** The first account becomes the admin, so sign up before you share the link. To name the admin instead, set `RAG_AUTH__ADMIN_EMAILS` to your address (several: separated by commas), and still create that account yourself straight away: without a mail server, signing up does not prove an address. If one of the addresses there is not an email address, the server does not start. After that anyone can register as a member. Members can add files that only they can search, ask questions, open every step, use the index lab, and read how the server is set up. They cannot change settings or wipe anything.

**What a member can cost you.** Each account may ask 20 questions a minute and 300 a day (`RAG_LIMITS__QUESTIONS`, `RAG_LIMITS__QUESTIONS_PER_DAY`), and sign-ups are limited to 10 an hour per network. That slows a bill down but does not cap it: there is no limit on the questions of all accounts together, so set a spending limit with the provider of the chat model. With rewording switched on (`RAG_QUERY_EXPANSION__ENABLED`), every search asks the chat model as well. The index lab runs on the member's own device. The server sends it the vectors of their passages (that and reading a file's passages: 240 requests a minute, 1,000 a day) and turns their questions into vectors, which counts as one search for every 2,000 characters (60 searches a minute, 2,000 a day). With a mail server, the whole site sends at most 200 sign-up codes a day (`RAG_LIMITS__SIGN_UP_CODES_PER_DAY`) and 200 mails with a link for a new password (`RAG_LIMITS__RESET_MAILS_PER_DAY`), to stay within what a mail account may send: set them lower where yours may send less. The day begins at midnight UTC. Someone who asks for a link after the last of the day is answered as ever, since anything else would tell that the address has an account; only the log says that none was sent. [`.env.example`](.env.example) lists every limit, and every other setting.

**Your site counts how it is used**, unless you switch that off with `RAG_USAGE__COUNTED=false`. It writes down which pages and features each account uses, by the hour, for 12 months, in your own database, and never what was typed or added. You see totals on the Dashboard, under Usage: of each day once it is over, and without what you did yourself. Each person can turn it off for their account, and the Privacy page (`/privacy`) tells them all of it. Whether that meets the law where your visitors live, for example the EU's rules on consent, is for you to check. [The architecture notes](docs/ARCHITECTURE.md#counting-how-the-site-is-used) say exactly what is stored.

## Vercel

`vercel.json` deploys the frontend and backend as one project on one address.

1. Import the repo in Vercel and leave **Root Directory** empty.
2. In **Storage**, create a **Neon** database and connect it to the project. That sets `DATABASE_URL`.
3. Add these environment variables:

   | Name | Value |
   |---|---|
   | `RAG_AUTH__JWT_SECRET` | `python -c "import secrets; print(secrets.token_urlsafe(48))"` |
   | `RAG_SECRET_KEY` | `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"` |
   | `RAG_AUTH__FRONTEND_URL` and `RAG_AUTH__PUBLIC_BASE_URL` | your site's address |

4. Deploy, sign up, then choose a chat provider in **Settings**, or set the chat model here as well (below).

Keep `RAG_SECRET_KEY` safe: if it changes, saved provider keys have to be entered again, and conversations saved until then cannot be opened unless the old key comes back. The same goes for pipelines, test questions and measurements, and for the text kept from files, where pipelines are on.

Optional variables:

| Name | Value |
|---|---|
| `RAG_AUTH__ADMIN_EMAILS` | your email address; several separated by commas |
| `RAG_AUTH__SMTP_HOST`, `…_PORT`, `…_USER`, `…_PASSWORD`, `…_FROM` | a mail server, so that new accounts confirm their address and forgotten passwords can be reset by email (below). Without one anyone can sign up with an address that is not theirs, and nobody can reset a forgotten password: the page behind "Forgot it?" says so, and the link is not written to the log either |
| `RAG_AUTH__SMTP_REPLY_TO` | where an answer to that mail goes, if the address it comes from receives nothing |
| `RAG_AUTH__GOOGLE_CLIENT_ID`, `…_GOOGLE_CLIENT_SECRET`, `RAG_AUTH__GITHUB_CLIENT_ID`, `…_GITHUB_CLIENT_SECRET` | an OAuth app from that provider (below). Its button appears on the sign-in page once both of its values are set |
| `RAG_DATABASE__ENCRYPT_PASSAGES` | `true` to encrypt the files people add (below) |
| `RAG_USAGE__COUNTED` | `false` to stop counting how the site is used (above). What was counted before stays until it is 12 months old |
| `RAG_PIPELINES__ENABLED` | `true` to let each account put together its own way from a file to an answer, ask through it and measure it. The Privacy page then also says what is kept and sent for that. It is one setting for the whole project: the server reads it when it starts, and the site when it is built. A variable of the project reaches both, so set it once, for builds too, and deploy anew after a change. If only the server has it, the menu names the rooms Build and Evaluate as soon as the browser has asked the server, but their addresses, and that of a shared pipeline (`/p`), have no page. If only the site was built with it, the two rooms stand in the menu until the server has answered, and then go. A site that is built apart from its server (`NEXT_PUBLIC_API_BASE_URL` is another address than `/`) does not read it, and goes by what the server says. Turned off again, what accounts kept through it stays in the database: the text of their files, pipelines, passages, test questions and measurements go only with their file or their account, and the Privacy page no longer speaks of them. So turn it off for a time and not for good, or say so to the people who use the site |
| `RAG_LLM_KEY` | `<the provider's key>`: the API key of the chat provider that `RAG_LLM__PROVIDER` names (below) |
| `RAG_LLM__PROVIDER` | the chat provider: `anthropic`, `gemini`, `groq`, `openai` or `openrouter`. With `RAG_LLM_KEY` it fixes the chat model of the server. A name that is not known stops the server from starting |
| `RAG_LLM__MODEL` | the id of one of that provider's models, such as `claude-sonnet-5-6`. Without it the first model on this version's list for the provider is used, and the log says which |
| `RAG_LLM__ALLOWED_BASE_URLS` | a JSON list of other addresses the chat model may be pointed at from Settings (a proxy of yours). Without it only each provider's own address is taken |
| `NEXT_PUBLIC_CONTACT_EMAIL` | the address the Privacy page (`/privacy`) gives for questions. Without it the page says that no address was given. It is read when the site is built, so redeploy after changing it |
| `NEXT_PUBLIC_GITHUB_SPONSORS_URL` | the address of a GitHub Sponsors page (`https://github.com/sponsors/NAME`), once it is live. The site then has a Support page (`/support`) that leads there, with a link at the top of every page, one at the end of the home page, one in the footer and one on About. The page says that the money goes to the person named in `MAKER` (`frontend/src/lib/site.ts`), so change that on a copy of your own. Read when the site is built |
| `NEXT_PUBLIC_UPI_ID`, `NEXT_PUBLIC_UPI_NAME` | a UPI ID, and the name that UPI apps show for it: another way to give on the same page, as text to copy and as a QR code. Set both or neither. Without any of these three there is no Support page and no link to one. Read when the site is built |
| `NEXT_PUBLIC_MAIL_SERVICE`, `NEXT_PUBLIC_MAIL_SERVICE_KEEPS_FOR` | what the Privacy page says of your mail server: the company with its country ("Example Mail, a company in Norway"), and how long it keeps a copy of a mail ("30 days"). Without them the page names nobody. Read at the build too |
| `NEXT_PUBLIC_CONTACT_PASSED_ON_BY`, `…_CONTACT_KEPT_AT`, `…_CONTACT_ANSWERED_THROUGH` | what it says of mail to the contact address: the company that passes it on, the one at which your mailbox is, and the one your answers go out through. Each is said only if it is set, so set only what is true. Read at the build too |

**Setting the chat model here instead of in Settings.** Set `RAG_LLM_KEY` and `RAG_LLM__PROVIDER`, and `RAG_LLM__MODEL` if you want a certain model, and redeploy. Every answer, and whatever else asks a chat model, then goes to that provider at its own address with that key. Settings shows the provider and the model, says that whoever runs the server has set them, and has no field to change them. The server refuses such a change too, and any change to a provider's key. No page, no answer of the server and no line of its log shows the key or a part of it; the admin can only test whether the provider takes it. The other settings are changed as before. What was chosen in Settings earlier, keys included, stays saved and is used again once you take one of the first two away. With only one of them set nothing is fixed, and the log says at the start which is missing. This works the same on your own machine, with the three in `.env`.

**Encrypting the files people add.** Set `RAG_DATABASE__ENCRYPT_PASSAGES=true` and redeploy. Files already stored are encrypted when the server starts, and Settings shows whether all of them are. From then on they can only be read with `RAG_SECRET_KEY`. If the key changes, the server starts but serves no files until the old key is back, and the only other way out is to delete all files. If the variable is missing while this option is on, the server does not start. Back the key up with the database, and do not roll back to an older version while encrypted files are stored. This keeps a copy of the database (a backup, a leaked connection string, a database branch) from being read; it does not hide anything from you, who hold the key. Turning it off later stores new files unencrypted and still reads the encrypted ones.

**Emails.** With a mail server set, signing up sends an 8-digit code to the address and makes the account once it is typed; accounts that exist already carry on as they are. Someone who signs up with an address that has an account is told the same on the page, and the mail says that there is one. Any mail server that takes a login works: set its host, port 587 or 465, the login, and the address the mail should come from. The connection is always encrypted and the server's certificate is checked; a server that offers no encryption is sent nothing. With Gmail that is `smtp.gmail.com`, `587`, the Gmail address, and an [app password](https://myaccount.google.com/apppasswords) (not the account's own password; the account needs 2-Step Verification), and the mail comes from that address. Redeploy after adding the variables, then sign up once yourself: if the mail settings are wrong, nobody can. Here mail is sent before the request is answered, because work still going when a response has gone may be paused and never finish. So that a reset request does not show whether an address has an account, every one that is not refused is answered after the same 5 seconds (`RAG_AUTH__RESET_FLOOR_SECONDS`), whether or not there was a mail to send and however the mail server behaved. The mail server has that long to take the mail: one that has not by then is given up on, and the log says so.

**Changing the mail server.** Two traps. `RAG_AUTH__SMTP_FROM` has to be set: without it the mail comes from `RAG_AUTH__SMTP_USER`, which at a mail service is often a plain word and no address. And change the host, the port, the user, the password and the From all before one deploy: a new host with the old password sends nothing, and nobody can sign up. One you leave out goes on counting under its old name (`VFR_AUTH__…`), if it is set there. Change what the Privacy page says of the mail server (`NEXT_PUBLIC_MAIL_SERVICE` above) in the same deploy. Then sign up once and ask for a new password once: the log says "Sent a sign-up code" and "Sent a password-reset email".

**Google and GitHub sign-in.** Create an OAuth app with the provider and give it these callback addresses, then add its client ID and secret as the variables above and redeploy:

```
https://your-site.vercel.app/api/v1/auth/google/callback
https://your-site.vercel.app/api/v1/auth/github/callback
```

Google: in the Cloud console, an OAuth client of type "Web application" with that callback as an authorised redirect URI; it asks for the address, the name and the picture (`openid email profile`). Google's sign-in screen wants a privacy policy on your own site: give it `https://your-site.vercel.app/privacy`. GitHub: under Settings ▸ Developer settings ▸ OAuth Apps, with your site's address as the homepage; it reads the account's profile, for the name and the picture, and its addresses (`read:user user:email`). Only an address the provider has verified is accepted.

**Search engines.** Three settings are read when the site is built, so redeploy after changing one. `NEXT_PUBLIC_SITE_URL` is your site's address (`https://your-site.vercel.app`, or a domain of your own): it is the canonical address of every page, and stands in `/sitemap.xml`, `/robots.txt` and what a shared link shows. Set it on every copy: without it these name the public site, `https://ragobservatory.com`, and a search engine takes your pages for copies of its. `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION` and `NEXT_PUBLIC_BING_SITE_VERIFICATION` prove to Google Search Console and Bing Webmaster Tools that the site is yours: add the site there, choose the HTML tag, and set the text of its `content`. Then give both the address of the sitemap. Once a change to the pages is live, `.github/workflows/indexnow.yml` asks Bing and a few other search engines (not Google) to read them again, by way of `scripts/indexnow.py`. For a copy of the site, change the address in `frontend/src/lib/site.ts` and the name of the repository in that file, or delete it. A preview build tells crawlers to stay away.

**Preview builds.** Vercel gives the preview deployment of every branch the live `DATABASE_URL`. The app keeps a preview's accounts and files in a separate Postgres schema, `preview` (set when `VERCEL_ENV` is `preview` or `development`; a `RAG_DATABASE__SCHEMA_NAME` variable overrides it), so a preview never reads or writes the live site's data, and says "Preview build" on screen. All previews share that one schema; to start them afresh run `DROP SCHEMA preview CASCADE;` and the next preview recreates it. The database role needs permission to create a schema, which Neon's does. A preview's `/health` shows `"preview": true`.

**Limits and the caller's address.** The hosted entry point sets `RAG_API__TRUSTED_PROXIES=1`, because Vercel puts the caller's address in `X-Forwarded-For`. After the first sign-in the log says "Rate limits take the caller's address from X-Forwarded-For … looked public": if it says "private", every visitor is being counted as one.

**The Python it runs on.** The [README](README.md#run-it-yourself) names the releases of Python that have a fix you want. Here Vercel chooses the release. By [its documentation](https://vercel.com/docs/functions/runtimes/python/python-version) it is one of 3.12 as long as the repository asks for no other version in `pyproject.toml` or `.python-version`, and this one asks for none. To see which it is, look in the runtime logs for the line "Starting on Python …", which the server writes each time an instance starts.

**Limits of the free plan.** A file can be up to 32 MB (`RAG_INGESTION__MAX_UPLOAD_BYTES`): Vercel refuses requests over 4.5 MB, so the web form sends a larger file in parts. Reading one may take 60 seconds and 768 MB of memory (`RAG_INGESTION__READ_SECONDS`, `RAG_INGESTION__READ_MEMORY_MB`). The server holds 3,000 passages in all, about 1.5 million characters (`RAG_INGESTION__MAX_CHUNKS`), and 1,000 per member (`RAG_INGESTION__MAX_CHUNKS_PER_USER`). So three members can fill it, and then nobody else can add anything: give each member less, or the server more, before you share it widely. A table of 4,000 rows of 100 characters fills a member's share; a file for which there is no room is refused whole, and the message says how much of it would fit. The first visit after a quiet spell takes a few seconds longer. Vercel includes 4 hours of compute a month and can pause the project if you go over.

## Your own machine

The ML stack needs about 1 GB of RAM, more than free cloud tiers offer. This setup runs the backend on your own machine behind a free tunnel and hosts only the frontend:

| Part | Where |
|---|---|
| Frontend | [Vercel](https://vercel.com), free tier |
| Backend | your machine, through an [ngrok](https://ngrok.com) static domain |
| Accounts database | local SQLite, or free Postgres from [Neon](https://neon.tech) / [Supabase](https://supabase.com) |

### 1. Configure the backend

Install the backend as the [README](README.md#run-it-yourself) says, then:

```bash
cp .env.production.example .env
```

Fill in `.env`; the comments there explain each value. The backend refuses to start until `RAG_AUTH__JWT_SECRET` is a private random value. You will have the two URLs after steps 2 and 3.

Behind ngrok or cloudflared, keep `RAG_API__TRUSTED_PROXIES=1` (it is in the example file). Otherwise every visitor looks like the tunnel, and they all share one allowance of sign-ups and sign-ins. After the first sign-in the log line "Rate limits take the caller's address from …" should say X-Forwarded-For and "looked public".

### 2. Start the backend and tunnel

Claim your free static domain at **dashboard.ngrok.com ▸ Domains**, then:

```bash
brew install ngrok
ngrok config add-authtoken YOUR_TOKEN
ngrok http 8000 --url=https://your-name.ngrok-free.app
```

Set `RAG_AUTH__PUBLIC_BASE_URL` to that URL and start the backend in another terminal:

```bash
python -m src.api
curl https://your-name.ngrok-free.app/health
```

It reads the whole `.env`. What is set in the environment comes before it. As it starts, the log says which database holds the accounts ("Accounts and conversations are kept in …") and which key encrypts the chat providers' API keys, and for each whether `.env` or the environment names it.

On macOS, `caffeinate -s python -m src.api` keeps the machine from sleeping.

With Docker, add `--env-file .env` to the `docker run` line of the README: it reads the whole file too.

**Without an ngrok account**, `cloudflared tunnel --url http://localhost:8000` works too, but its URL changes on every run. You then have to update `RAG_AUTH__PUBLIC_BASE_URL`, the Vercel variable and any OAuth redirect URIs each time.

### 3. Deploy the frontend

1. In Vercel, import the repo and set **Root Directory** to `frontend`.
2. Add `NEXT_PUBLIC_API_BASE_URL` with your tunnel URL, and `NEXT_PUBLIC_CONTACT_EMAIL` if the Privacy page should give an address (see the Vercel section), then deploy.
3. Put the resulting Vercel URL in `RAG_AUTH__FRONTEND_URL` and `RAG_API__CORS_ORIGINS`, and restart the backend.

`NEXT_PUBLIC_*` values are baked in at build time, so changing one needs a redeploy.

### 4. Optional: Google and GitHub sign-in

Create an OAuth app with the provider, using this callback URL:

```
https://your-name.ngrok-free.app/api/v1/auth/google/callback
https://your-name.ngrok-free.app/api/v1/auth/github/callback
```

Add the client ID and secret to `.env` and restart. A button appears on the sign-in page for each provider whose two values are set.

### 5. Choose a chat model

Run `ollama pull llama3.2` and pick it in **Settings**, or paste a hosted provider's API key there.

### Troubleshooting

| Symptom | Fix |
|---|---|
| CORS error in the browser | `RAG_API__CORS_ORIGINS` must be a JSON array holding the exact Vercel origin, without a trailing slash |
| `redirect_uri_mismatch` | The registered callback must match `RAG_AUTH__PUBLIC_BASE_URL` exactly |
| `curl` returns an ngrok HTML page | Add `-H "ngrok-skip-browser-warning: 1"` (the frontend already does) |
| Signing in works, but soon after everything asks to sign in again | The server no longer accepts the session. Check that `RAG_AUTH__JWT_SECRET` and the database are the same each time it starts |
| Database SSL errors | Keep `?sslmode=require`; a paused Neon project wakes on the next connection |
| Everyone's account is gone after an update | They are in `var/app.db`: earlier versions, started with `python -m src.api`, ignored `DATABASE_URL` in `.env`. The log says so at the start ("There are accounts in … too"). Remove that line to go on with them. They ignored `RAG_SECRET_KEY` there too, and encrypted the provider keys with the file `var/secrets.key`: those keys still open as long as that file is there |
| A Vercel build stops with "gave up after try …" | The models could not be downloaded for about two minutes. Deploy again. If it gave up after try 1 with an HTTP error such as 404, the file is not there any more, and `scripts/fetch_models.py` has to name another |
| The Files page says the stored files could not be opened | The admin sees the reason there. Fix it and restart, or delete all files and add them again |
| Everyone is signed out after an update | Expected once: a session now ends when its password changes, and sessions from before that rule are not accepted. Sign in again |
| A member sees no server figures on the dashboard, and no times in the steps of a search | Intended: counters that add up everyone's activity, and exact times, are for the admin |
| "Too many sign-in attempts" (or sign-ups, questions, files) | A limit was reached; the message says when to try again. If it happens to everyone at once behind a proxy, `RAG_API__TRUSTED_PROXIES` is wrong (see above) |
| The page for a forgotten password says that this server can't send password reset emails | No mail server is set (`RAG_AUTH__SMTP_*`). Someone still signed in can change theirs under Account |
| A mail server is set but no email arrives, or signing up says the code could not be sent | The log line "Password-reset email could not be sent (…)" or "Sign-up code could not be sent (…)" names why. `SMTPAuthenticationError`: a wrong login (Gmail wants an app password). `SSLCertVerificationError`: a certificate that is not trusted, or is for another name. `SMTPNotSupportedError`: the server offers no encryption on that port, or takes no login there. `SSLError`: port 465 is set but the server does not speak TLS on it (try 587). `gaierror`: a wrong host name. `ConnectionRefusedError`: a wrong port. `SMTPServerDisconnected` or `TimeoutError`: a wrong port too (one that expects TLS from the first byte has to be 465), or a server too slow (on Vercel a reset has 5 seconds; a sign-up has 20 everywhere). "No password-reset email was sent: this site has sent all it may for today": the limit `RAG_LIMITS__RESET_MAILS_PER_DAY` was reached. Also look in the spam folder |
| A preview build shows none of the live site's accounts or files | Intended: previews keep their own data (see "Preview builds") |
| "RAG_SECRET_KEY is not set on this server" | With `RAG_STORAGE=database` the providers' keys are encrypted with it. Set it (the command is in the table under Vercel) and redeploy |
| "The file with the saved API keys … cannot be read" | `var/secrets.json` is damaged. Put it right, or move it away, start again and enter the keys again |
| "1 place on the server could not be cleaned and may still hold its text" | The log says which place. The folder of an index, or an export: another program has it open, or the server may not delete it; the next start tries a folder again, and an export you delete by hand. The library's own files: the disk is probably full; the next change or start tries again. The cache: it could not be reached, and its entries go when they expire |
| Settings refuses a chat model's address | Where people sign in, only each provider's own address is taken, for Ollama also the one in `RAG_LLM__BASE_URL`, plus those in `RAG_LLM__ALLOWED_BASE_URLS` |
| Settings has no field for the chat model or its key | Whoever runs the server has set them in its environment (`RAG_LLM__PROVIDER` and `RAG_LLM_KEY`). Change them there, or take one of them away to choose in Settings again |
| Settings says that the chosen model is not in use | The reason stands beside it, such as a saved key that cannot be opened. Put that right and choose the model again. Until then the model before it answers, or on a hosted server none |
| The log says "These settings are still read from their old names" | Names that began with `VFR_` go on working. Rename them to `RAG_` when it suits you; where both are set, the `RAG_` one counts |
| A tool misses the `X-Process-Time-Ms` header | Responses no longer carry it. Request times are in the log (`elapsed_ms`) and at `/api/v1/metrics/prometheus` |
