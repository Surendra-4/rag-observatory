# Deployment

There are two ways to put the RAG Observatory online. Both can be done on free plans; a hosted chat model may cost money.

| | [Vercel](#vercel) | [Your own machine](#your-own-machine) |
|---|---|---|
| Stays up when your computer is off | yes | no |
| Features | everything but FAISS indexes on the server, background jobs, Ollama, OCR and the multilingual profiles | everything |
| Documents | kept in Postgres | kept on your disk, in `indices/` |

**Create your own account first, whichever you choose.** The first account becomes the admin, so sign up before you share the link. To name the admin instead, set `RAG_AUTH__ADMIN_EMAILS` to your address (several: separated by commas), and still create that account yourself straight away: without a mail server, signing up does not prove an address. If one of the addresses there is not an email address, the server does not start. After that anyone can register as a member. Members can add files that only they can search, ask questions, open every step, use the index lab, and read how the server is set up. They cannot change settings or wipe anything. Nobody can add a file for everyone, and nobody, the admin included, can read or delete another account's files in the app. A file that is stored without an owner, as files are while sign-in is off, is the admin's own.

**What a member can cost you.** Each account may ask 20 questions a minute and 300 a day (`RAG_LIMITS__QUESTIONS`, `RAG_LIMITS__QUESTIONS_PER_DAY`), and sign-ups are limited to 10 an hour per network. That slows a bill down but does not cap it: unless `RAG_PIPELINES__ENABLED` is on, there is no limit on the questions of all accounts together ([What can cost money](#what-can-cost-money)). So set a spending limit with the provider of the chat model. With rewording switched on (`RAG_QUERY_EXPANSION__ENABLED`), every search asks the chat model as well. The index lab runs on the member's own device. The server sends it the vectors of their passages (that and reading a file's passages: 240 requests a minute, 1,000 a day) and turns their questions into vectors, which counts as one search for every 2,000 characters (60 searches a minute, 2,000 a day). With a mail server, the whole site sends at most 200 sign-up codes a day (`RAG_LIMITS__SIGN_UP_CODES_PER_DAY`) and 200 mails with a link for a new password (`RAG_LIMITS__RESET_MAILS_PER_DAY`), and, where [new findings by mail](#vercel) are on, 30 mails that confirm a sign-up (`RAG_LIMITS__NEWSLETTER_CONFIRM_MAILS_PER_DAY`) and 50 mails of findings (`RAG_NEWSLETTER__MAILS_A_DAY`), to stay within what a mail account may send: set them lower where yours may send less. The day begins at midnight UTC. Someone who asks for a link after the last of the day is answered as ever, since anything else would tell that the address has an account; only the log says that none was sent. [`.env.example`](.env.example) lists every limit, and every other setting.

**Your site counts how it is used**, unless you switch that off with `RAG_USAGE__COUNTED=false`. It writes down which pages and features each account uses, by the hour, for 12 months, in your own database, and never what was typed or added. You see totals on the Dashboard, under Usage: of each day once it is over, and without what you did yourself. The admin page (below) shows the same counting as exact numbers, today's included. Each person can turn it off for their account, and the Privacy page (`/privacy`) tells them all of it. Whether that meets the law where your visitors live, for example the EU's rules on consent, is for you to check. [The architecture notes](docs/ARCHITECTURE.md#counting-how-the-site-is-used) say exactly what is stored.

**The admin page**, `/admin`, shows you every account with its name and email address, when each was last active and how often it asked, searched and added files, and how the site is used, day by day. It opens for the admin alone, signed in and with a **confirmed** address: the code mailed at sign-up confirms it, and so does signing in with Google or GitHub, or a new password through the mailed link. A server without sign-in has no such page. What it shows belongs on your Privacy page. Where new findings by mail are on (below), it is also where you send them.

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
| `RAG_AUTH__ADMIN_EMAILS` | your email address; several separated by commas. Set it on a hosted site: without it the first account made is the admin, whoever makes it, and the admin reads every account's name and address on `/admin` |
| `RAG_AUTH__SMTP_HOST`, `…_PORT`, `…_USER`, `…_PASSWORD`, `…_FROM` | a mail server, so that new accounts confirm their address and forgotten passwords can be reset by email (below). Without one anyone can sign up with an address that is not theirs, and nobody can reset a forgotten password: the page behind "Forgot it?" says so, and the link is not written to the log either |
| `RAG_AUTH__SMTP_REPLY_TO` | where an answer to that mail goes, if the address it comes from receives nothing |
| `RAG_AUTH__GOOGLE_CLIENT_ID`, `…_GOOGLE_CLIENT_SECRET`, `RAG_AUTH__GITHUB_CLIENT_ID`, `…_GITHUB_CLIENT_SECRET` | an OAuth app from that provider (below). Its button appears on the sign-in page once both of its values are set |
| `RAG_NEWSLETTER__ENABLED` | `true` to offer new findings by mail (below). It needs the mail server |
| `RAG_MAIL__SIGNED_BY`, `RAG_MAIL__RUN_FROM` | your first name and your country, for the mails the site sends |
| `RAG_DATABASE__ENCRYPT_PASSAGES` | `true` to encrypt the files people add (below) |
| `RAG_USAGE__COUNTED` | `false` to stop counting how the site is used (above). What was counted before stays until it is 12 months old |
| `RAG_ALERTS__TO` | your email address, to get a mail about the first failure of a kind on a day (UTC): the kind of error, where in the code, the route, the reference that the log has too, and the version, with a link to the Dashboard. Without it no mail goes out, and the admin sees the same on the Dashboard, under Errors, for 30 days. It goes out through the mail server above (`RAG_AUTH__SMTP_*`), so it needs one. While the database itself is away nothing can be counted, so no mail goes out: only the log says it then. On Vercel set it for Production alone, or a preview build mails you too. An address that is none stops the server from starting |
| `RAG_ALERTS__MAILS_PER_DAY` | how many of those mails go out in a day at most, about all kinds together: 5 unless you set another number. They count towards what your mail account may send, beside the sign-up codes and the reset links |
| `RAG_PIPELINES__ENABLED` | `true` to let each account put together its own way from a file to an answer, ask through it and measure it. The Privacy page then also says what is kept and sent for that. It is one setting for the whole project: the server reads it when it starts, and the site when it is built. A variable of the project reaches both, so set it once, for builds too, and deploy anew after a change. If only the server has it, the menu names the rooms Build and Evaluate as soon as the browser has asked the server, but their addresses, and that of a shared pipeline (`/p`), have no page. If only the site was built with it, the two rooms stand in the menu until the server has answered, and then go. A site that is built apart from its server (`NEXT_PUBLIC_API_BASE_URL` is another address than `/`) does not read it, and goes by what the server says. Turned off again, what accounts kept through it stays in the database: the text of their files, pipelines, passages, test questions and measurements go only with their file or their account, and the Privacy page no longer speaks of them. So turn it off for a time and not for good, or say so to the people who use the site |
| `RAG_LLM_KEY` | `<the provider's key>`: the API key of the chat provider that `RAG_LLM__PROVIDER` names (below) |
| `RAG_LLM__PROVIDER` | the chat provider: `anthropic`, `gemini`, `groq`, `openai` or `openrouter`. With `RAG_LLM_KEY` it fixes the chat model of the server. A name that is not known stops the server from starting |
| `RAG_LLM__MODEL` | the id of one of that provider's models, such as `claude-sonnet-5-6`. Without it the first model on this version's list for the provider is used, and the log says which |
| `RAG_LLM__ALLOWED_BASE_URLS` | a JSON list of other addresses the chat model may be pointed at from Settings (a proxy of yours). Without it only each provider's own address is taken |
| `RAG_LLM__COUNTRY_HEADER`, `RAG_LLM__COUNTRIES`, `RAG_LLM__REGION_HEADER`, `RAG_LLM__REGIONS_LEFT_OUT` | answers and new accounts only where the chat model may be used (below). Without the first two, anyone anywhere gets both |
| `NEXT_PUBLIC_CONTACT_EMAIL` | the address the Privacy page (`/privacy`) gives for questions. With it, that page and the Terms also promise, in your name, that a request about somebody's data is answered within four weeks, and that a complaint is acknowledged within 24 hours and decided within 7 days: change these in `frontend/src/lib/site.ts` if you cannot keep them. Without it the page says that no address was given. It is read when the site is built, so redeploy after changing it |
| `NEXT_PUBLIC_GITHUB_SPONSORS_URL` | the address of a GitHub Sponsors page (`https://github.com/sponsors/NAME`), once it is live. The site then has a Support page (`/support`) that leads there, with a link at the top of every page, one at the end of the home page, one in the footer and one on About. The page says that the money goes to the person named in `MAKER` (`frontend/src/lib/site.ts`), so change that on a copy of your own. Read when the site is built |
| `NEXT_PUBLIC_UPI_ID`, `NEXT_PUBLIC_UPI_NAME` | a UPI ID, and the name that UPI apps show for it: another way to give on the same page, as text to copy and as a QR code. Set both or neither. Without any of these three there is no Support page and no link to one. Read when the site is built |
| `NEXT_PUBLIC_MAIL_SERVICE`, `NEXT_PUBLIC_MAIL_SERVICE_KEEPS_FOR` | what the Privacy page says of your mail server: the company with its country ("Example Mail, a company in Norway"), and how long it keeps a copy of a mail ("30 days"). Without them the page names nobody. Read at the build too |
| `NEXT_PUBLIC_CONTACT_PASSED_ON_BY`, `…_CONTACT_KEPT_AT`, `…_CONTACT_ANSWERED_THROUGH` | what it says of mail to the contact address: the company that passes it on, the one at which your mailbox is, and the one your answers go out through. Each is said only if it is set, so set only what is true. Read at the build too |
| `NEXT_PUBLIC_RUN_FROM` | the country you run the site from, for the Privacy page ("Norway"). Read at the build too, as all that follow |
| `NEXT_PUBLIC_HOSTING_SERVICE`, `NEXT_PUBLIC_DATABASE_SERVICE`, `NEXT_PUBLIC_CHAT_SERVICE` | the companies behind the site, each with its country ("Example Hosting, a company in Norway"): who hosts it, whose database it is, and whose chat model answers. The Privacy page names them. Without them the pages say that such companies may be at work, and name nobody. Change them in the same deploy as the service itself |
| `NEXT_PUBLIC_DATA_KEPT_IN` | the country in which the server and the database are, which need not be that of the companies |
| `NEXT_PUBLIC_HOSTING_SERVICE_KEEPS_LOGS_FOR`, `NEXT_PUBLIC_CHAT_SERVICE_KEEPS_FOR` | how long the host keeps the server's log ("one hour"), and how long the chat model's company keeps what it is sent, by its own rules ("30 days at most"). Each is said only of a company that is named |
| `NEXT_PUBLIC_BACKUPS_KEPT_FOR` | how long you keep copies of the database: `five nights` once `backup.yml` is [switched on](#copies-of-the-database). Without it the Privacy page gives no time |
| `NEXT_PUBLIC_TERMS_LAW` | the country whose law applies to the Terms page (`/terms`), as it stands after “The law of”: `Norway`. The page then ends with one more part: that this law applies, and that a dispute about the terms goes to the courts there. Without it the page has no such part. Which it is, is for whoever runs the site to decide, best with a lawyer. Read at the build too |
| `NEXT_PUBLIC_ROOMS_BY_COUNTRY` | `true` where the server offers accounts and answers only in the countries where the chat model's company offers its service. The Terms and the Privacy page then say so, and that the server learns the country of a request from its host and keeps nothing of it. Set it together with that check on the server (`RAG_LLM__COUNTRY_HEADER` and `RAG_LLM__COUNTRIES`), never alone: without the check the words are not true. Read at the build too |

**Setting the chat model here instead of in Settings.** Set `RAG_LLM_KEY` and `RAG_LLM__PROVIDER`, and `RAG_LLM__MODEL` if you want a certain model, and redeploy. Every answer, and whatever else asks a chat model, then goes to that provider at its own address with that key. Settings shows the provider and the model, says that whoever runs the server has set them, and has no field to change them. The server refuses such a change too, and any change to a provider's key. No page, no answer of the server and no line of its log shows the key or a part of it; the admin can only test whether the provider takes it. The other settings are changed as before. What was chosen in Settings earlier, keys included, stays saved and is used again once you take one of the first two away. With only one of them set nothing is fixed, and the log says at the start which is missing. This works the same on your own machine, with the three in `.env`. If the provider is another one than before, change what the site says of it (`NEXT_PUBLIC_CHAT_SERVICE` above) in the same deploy.

**Offering answers only where the chat model may be used.** A company that offers a chat model lists the places where it does, and whoever runs a server answers for who uses it there. Look up your provider's list and its terms before you set this; nothing about them is built in. With the first two settings below, a request from anywhere else gets no call to a chat model (no answer, no restating or rewording, no suggested questions, no judging, no step of a pipeline that asks it) and makes no account (by email, Google or GitHub). Everything else stays open: the pages, signing in to an account that exists, adding, searching with "Passages only", and deleting. A refused request is answered 451 with the code `not_offered_here`. It is counted against no limit and no budget, and is not logged as a failure.

| Name | Value |
|---|---|
| `RAG_LLM__COUNTRY_HEADER` | the request header in which your host tells the visitor's country. On Vercel it is `x-vercel-ip-country` |
| `RAG_LLM__COUNTRIES` | the countries where answers are offered, as ISO 3166-1 alpha-2 codes with commas between them: `IN,US,GB` (not `UK`). Include the territories that your provider counts with a country, since a host names them by their own codes (`PR`, not `US`) |
| `RAG_LLM__REGION_HEADER` | only where a part of a country is left out: the header that tells the part. On Vercel it is `x-vercel-ip-country-region` |
| `RAG_LLM__REGIONS_LEFT_OUT` | the parts that are left out, as ISO 3166-2 codes with commas between them: `XX-12,XX-7` |

**The header has to be one that your host sets itself, over whatever the visitor sends.** A header that a visitor can send makes the check worth nothing: behind a proxy of your own, have it set the header, or remove what came in. A header that is missing, empty, sent twice or holds no listed code is refused, and so is a request from a country with a part left out whose part is not told. So with the two set, a server that no host or proxy puts in front of refuses everyone. A proxy between the visitor and your host (Cloudflare with the proxy switched on, say) makes the host tell the country of the proxy and not of the visitor: keep such a record "DNS only". The country is read for this decision and is neither stored nor logged by the server; your host's own logs are its own. A typo in a code stops the server from starting, and with only one of the first two set nobody is refused, which the log says at the start.

To see that the host writes over the header, send one of your own from a listed place, with a country that is not listed: `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://your-site/api/v1/auth/signup -H 'Content-Type: application/json' -H 'x-vercel-ip-country: ZZ' -d '{}'`. It should print 422 (the request is let through and then turned away as it holds nothing), and nothing is written. 451 means that your header was believed: then the check protects nothing.

**Encrypting the files people add.** Set `RAG_DATABASE__ENCRYPT_PASSAGES=true` and redeploy. Files already stored are encrypted when the server starts, and Settings shows whether all of them are. From then on they can only be read with `RAG_SECRET_KEY`. If the key changes, the server starts but serves no files until the old key is back, and the only other way out is the admin's "Delete all files": passages that cannot be read with the key go then, whoever's they are. If the variable is missing while this option is on, the server does not start. Back the key up with the database, and do not roll back to an older version while encrypted files are stored. This keeps a copy of the database (a backup, a leaked connection string, a database branch) from being read; it does not hide anything from you, who hold the key. Turning it off later stores new files unencrypted and still reads the encrypted ones.

**Emails.** With a mail server set, signing up sends an 8-digit code to the address and makes the account once it is typed; accounts that exist already carry on as they are. Someone who signs up with an address that has an account is told the same on the page, and the mail says that there is one. Any mail server that takes a login works: set its host, port 587 or 465, the login, and the address the mail should come from. The connection is always encrypted and the server's certificate is checked; a server that offers no encryption is sent nothing. With Gmail that is `smtp.gmail.com`, `587`, the Gmail address, and an [app password](https://myaccount.google.com/apppasswords) (not the account's own password; the account needs 2-Step Verification), and the mail comes from that address. Redeploy after adding the variables, then sign up once yourself: if the mail settings are wrong, nobody can. Here mail is sent before the request is answered, because work still going when a response has gone may be paused and never finish. So that a reset request does not show whether an address has an account, every one that is not refused is answered after the same 5 seconds (`RAG_AUTH__RESET_FLOOR_SECONDS`), whether or not there was a mail to send and however the mail server behaved. The mail server has that long to take the mail: one that has not by then is given up on, and the log says so.

**Changing the mail server.** Two traps. `RAG_AUTH__SMTP_FROM` has to be set: without it the mail comes from `RAG_AUTH__SMTP_USER`, which at a mail service is often a plain word and no address. And change the host, the port, the user, the password and the From all before one deploy: a new host with the old password sends nothing, and nobody can sign up. One you leave out goes on counting under its old name (`VFR_AUTH__…`), if it is set there. Change what the Privacy page says of the mail server (`NEXT_PUBLIC_MAIL_SERVICE` above) in the same deploy. Then sign up once and ask for a new password once: the log says "Sent a sign-up code" and "Sent a password-reset email".

**New findings by mail.** With a mail server set and `RAG_NEWSLETTER__ENABLED=true`, anyone can ask for your findings by mail, on the site or with a switch on the Account page, and confirms by a button in a mail. On `/admin` you try the mail of a finding on yourself, or on another address of yours, and then send it; it goes in batches while that page is open. Every mail has a link that stops them, and the mail program's own "unsubscribe" works. Before you turn it on:

- `RAG_AUTH__PUBLIC_BASE_URL` has to be your site's `https` address: a mail program posts its "unsubscribe" there.
- Keep `RAG_NEWSLETTER__MAILS_A_DAY` (50 unless you set it) well under what your mail service gives you in a day: the codes and links that people wait for come out of the same allowance. What a day does not take goes the next, when you press the button again.
- Give these mails a sender of their own with `RAG_NEWSLETTER__SENDER`, written as `Name <findings@your-mail-domain>`, on a domain your mail server sends for. Without it a finding arrives from the address of the codes and links (`RAG_AUTH__SMTP_FROM`).
- A mail service may ask that mail in bulk name an address (`RAG_NEWSLETTER__SENT_FROM` adds the line), and some refuse a second copy of a mail by a header of their own (`RAG_NEWSLETTER__IDEMPOTENCY_HEADER` names it).
- Make sure that it does not track what is opened or pressed: the site promises no tracking.
- `RAG_MAIL__SIGNED_BY` is the name under the welcome mail and each finding, and `RAG_MAIL__RUN_FROM` the country in every mail's last line ("The RAG Observatory, run from …"). Unset, the mails are unsigned and name no country.
- Send one to yourself and read its raw source: the two `List-Unsubscribe` headers must stand there as written, and be covered by the DKIM signature.
- Mail programs draw a mail each in their own way. To see it in another one, write another address of yours into **Send tests to** on `/admin` and press a finding's test button. The site keeps nothing of that address (your mail service keeps its own record of what it sends). Such a test counts against `RAG_NEWSLETTER__MAILS_A_DAY` like any, and besides there are at most 10 a day to other addresses (`RAG_LIMITS__NEWSLETTER_TEST_ELSEWHERE_PER_DAY`).
- Your Privacy page has to say what is kept, for how long, and that the mail service gets the addresses.

Turned off again, or with the mail server taken away, the links in mails already sent that stop the mails go on working, and so does the address for the mail service's notices (below) where its secret is set; the rest of it answers "not found". What was asked stays in the database and is still swept: a sign-up not confirmed after 7 days, the record of a stopped one after 3 years. [The architecture notes](docs/ARCHITECTURE.md#new-findings-by-mail) say what is stored.

**Notices of bounced mail and spam reports.** A mail service wants an address that bounces, or that marks your mail as spam, taken off your list. It can tell the site, and the site then stops the sign-up of that address for findings, as if its owner had stopped. Only the sign-up goes: an account stays, and the codes and links it asks for are still sent to it. To switch the notices on:

1. At the mail service, add an address for its notices: `https://<your site>/api/v1/newsletter/events`, for the events `email.bounced`, `email.complained` and `email.suppressed`.
2. The service shows a signing secret for that address. Put it into `RAG_NEWSLETTER__EVENTS_SECRET` at your host.
3. If the names of the service's three signature headers do not begin with `webhook` (they end in `-id`, `-timestamp` and `-signature`), put what they begin with into `RAG_NEWSLETTER__EVENTS_HEADERS`.
4. Deploy.
5. Send a test notice from the service's page and look for 204. A 401 says that the secret or the beginning of the header names is not the service's, or that your server's clock is more than 5 minutes off; a 404, that the secret is not set on the server that answered.

A bounce that the service calls temporary, such as for a full mailbox, changes nothing, and so does every other type of notice. The answer is 204 whether or not the address is on your list. With `RAG_NEWSLETTER__EVENTS_SECRET` blank that address answers "not found", and a mail that bounces or is marked as spam changes nothing on the site: the address stays on your list until its owner stops.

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

## Looking after the live site

What is described here runs on GitHub, where it costs a public repository nothing, and needs no account anywhere else. `smoke.yml`, `watch.yml`, `performance.yml` and `backup.yml` run only in the repository that they name. For a copy of the site, change that name in them, `ADDRESS` in `scripts/smoke.py` and `SITE` in `scripts/measure_pages.py`.

| Workflow | When | What it does | How you hear of it |
|---|---|---|---|
| `smoke.yml` | after each deployment of the live site | asks the site for about 40 things, as a visitor would (`scripts/smoke.py` says which) | an issue |
| `watch.yml` | every ten minutes | asks for the home page and the sign-in page and, four times a day, the server | an issue, and a mail about the red run |
| `performance.yml` | every Tuesday | measures three pages with Lighthouse and holds them to limits (`scripts/measure_pages.py`) | a mail about the red run |
| `audit.yml` | every Wednesday, and for a pull request that changes a requirements file or `package-lock.json` | looks for known vulnerabilities in the packages (`scripts/audit.py`) | a mail, or a red check at the pull request |
| `backup.yml` | every night, once it is switched on | makes a copy of the database and proves it. On the first of the month it practises a restore | a mail about the red run |

Each can be started by hand too: **Actions**, the workflow, **Run workflow**. The numbers of every run, with the time each answer took, are on its page. Once a month `.github/dependabot.yml` asks for up to three pull requests with newer packages.

### Watching the live site

**Who is told.** GitHub mails about a scheduled run that failed to [whoever last changed the `cron` line](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs) of that workflow, or switched it on again after it was off. A run that a deployment starts belongs to Vercel's account, and nobody gets a mail about it. So `smoke.yml` and `watch.yml` also open an issue and assign it to the owner of the repository, and GitHub mails about that. On GitHub, under **Settings ▸ Notifications**, both "Actions" and "Participating, @mentions and custom" have to be set to email.

**One issue, not many.** The watch looks three times, half a minute apart, before it says anything. It then opens one issue, "The site does not answer as it should", adds to it after an hour and after that every six, and closes it when all is well again. A run is red only when it has said something new. If the machine at GitHub reaches no other site either, the run says so and opens nothing.

**How often it really looks.** Ten minutes is what is asked for. GitHub [starts such runs late, or leaves some out, when it is busy](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), so half an hour can pass between two looks, and more. The server is asked only every six hours: it sleeps when nobody needs it, and to wake it takes time from the free plans (see [What can cost money](#what-can-cost-money)). While an issue is open it is asked every time.

**What it does not see.** That the database is away, that the chat model does not answer, or that no mail goes out. It would need an account for that. The nightly copy does connect to the database.

**After 60 quiet days it stops.** GitHub switches off the scheduled workflows of a public repository in which [nothing has happened for 60 days](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). A new commit starts the count again. To switch one on again: **Actions**, the workflow, **Enable workflow**, or `gh workflow enable watch.yml`, and the same for `performance.yml`, `audit.yml`, `backup.yml` and `ci.yml`.

### When a deployment is bad

**How to tell.** The issue "The last deployment did not pass its check" says what is wrong. `python scripts/smoke.py` looks from your own computer. The server's log is at Vercel under **Logs**. The free plan [keeps it for one hour](https://vercel.com/docs/plans/hobby), so read it first.

**Go back first, and look for the cause then.** At Vercel, on the project's overview: **Instant Rollback** on the tile of the production deployment, **Continue**, **Confirm Rollback**. It takes seconds and builds nothing. Or, in the folder of the project:

```bash
npx vercel link                             # once: ties the folder to the project
npx vercel list --environment production --status READY
npx vercel rollback https://ADDRESS         # of the one before the one that is live
npx vercel rollback status
```

The free plan goes back [to the deployment before and no further](https://vercel.com/docs/instant-rollback). To go back further, undo the commits (`git revert`, a pull request, a merge): that builds anew, which takes a few minutes.

**After that, nothing new goes live by itself.** Vercel [stops giving the site's address to new deployments](https://vercel.com/docs/instant-rollback#undo-a-rollback) once you have gone back. When the repaired version is merged and built, press **Manage** on the same tile, choose it and confirm, or run `npx vercel promote https://ITS-ADDRESS`. From then on every merge goes live again.

**What going back does not undo:**

- **Settings.** A deployment keeps the variables it was built with. If you have changed a key or a password since and the old one is no longer good, the version before does not work with it either. Then deploy its commit anew instead.
- **The database.** It stays as it is. An older version can live with that: a start only adds tables that are missing, and changes or drops none (`init_db` in `src/db/session.py`; `tests/test_tables.py` holds the columns). So the older version finds its own tables as they were and leaves the newer ones alone. The exception is encryption: files that were stored with `RAG_DATABASE__ENCRYPT_PASSAGES` on cannot be read by a version from before that setting. And what a bad version has deleted or written wrongly stays so. For that there are the [copies](#copies-of-the-database).
- **What has left the site:** mails, and questions sent to the chat model.

**If only the rooms Build and Evaluate are the trouble,** turn them off instead: `RAG_PIPELINES__ENABLED` in the [table of variables](#vercel) says how, and what stays stored.

**Then check:** run "Smoke test" by hand, which also closes the issue. Then sign in, open a file, and ask a question: no workflow does that.

### Copies of the database

Without anything done, Neon's free plan can bring the database back to any moment of [the last six hours](https://neon.com/docs/introduction/history-window), and no further. `backup.yml` keeps the last five nights besides. Every night it makes a branch in Neon, which is the database as it was at that moment. It reads the branch and holds every table against the live one, by the number of rows and the newest of them. A copy that is not right is deleted, and the run fails. It also fails, and deletes nothing, on the night on which most accounts, conversations or passages are gone since the night before: then you have four nights to look. On the first of the month it brings the newest copy up as a fresh database, does to it what a start of the server does, sees that no table or column is missing, counts every table, and deletes it again.

Nothing of the database comes to GitHub. The repository is public, and so are the log and the files of its runs: the log names tables, and no numbers.

**To switch it on:**

1. At Vercel: **Storage**, the database, **Open in Neon**. There, in the settings of the organization, **API keys ▸ Create new ▸ Project-scoped**, and choose the project. Such a key [cannot delete the project](https://neon.com/docs/manage/api-keys). It can read the database and delete the copies, so keep it nowhere else.
2. In the settings of the project in Neon, copy its **Project ID**.
3. On GitHub, in the repository: **Settings ▸ Secrets and variables ▸ Actions ▸ New repository secret**, twice: `NEON_API_KEY` and `NEON_PROJECT_ID`.
4. **Actions ▸ Backup ▸ Run workflow**, first with `copy` and then with `drill`. Both have to be green.
5. At Vercel, set `NEXT_PUBLIC_BACKUPS_KEPT_FOR` to `five nights` and deploy anew, so that the Privacy page says how long a copy is kept.

If the project has more than one database, name yours in a variable there, `NEON_DATABASE`. To switch it off, delete the two secrets, the branches that begin with `backup-` in Neon, and `NEXT_PUBLIC_BACKUPS_KEPT_FOR`.

**What to know about it.** What somebody deletes is still in the copies for up to five nights. The Privacy page says that deleting does not reach backups, and how long they are kept. The free plan has [ten branches](https://neon.com/docs/introduction/plans), and this takes seven. The copies are gone if the project at Neon is. For one outside, run `pg_dump --format=custom --file=somewhere-safe.dump "$DATABASE_URL"` on your own computer now and then, and keep the file as you would keep the database. Conversations, and all that is encrypted, open only with `RAG_SECRET_KEY`: keep that apart from it.

**A real restore.** Everything since the copy is lost: accounts, files, conversations. So if the damage is less than six hours old, go back to the minute before it (**From history**) instead of to a copy.

1. In Neon: the live branch, **Backup & Restore ▸ Restore from history**, and there **From another branch** and the copy, `backup-` with its day and time in UTC. **Next**, look it over, **Restore**. The site's [connection string stays the same](https://neon.com/docs/guides/branch-restore), and what was there until now is kept as a branch with `_old_` in its name. By the API it is one call:

   ```bash
   curl -X POST "https://console.neon.tech/api/v2/projects/$NEON_PROJECT_ID/branches/ID-OF-THE-LIVE-BRANCH/restore" \
     -H "Authorization: Bearer $NEON_API_KEY" -H "Content-Type: application/json" \
     -d '{"source_branch_id": "ID-OF-THE-COPY", "preserve_under_name": "before-the-restore"}'
   ```

2. Give `RAG_AUTH__JWT_SECRET` a new value and deploy anew. Otherwise sessions that were ended since the copy, by hand or by a new password, would be good again. Everyone then has to sign in again. The new deployment also makes sure that no server goes on with what it had read before.
3. Accounts and files that their owners have deleted since are back. The branch with `_old_` shows which: delete them once more.
4. Check as after a rollback, and start "Backup" by hand once.

Afterwards the live branch hangs on the copy it came from, and that copy and the older ones on the branch with `_old_`. Neon [deletes no branch that another hangs on](https://neon.com/docs/manage/branches), so those two stay, and the nightly run leaves them alone. There is room for them among the ten, but not for those of a second restore: then lower `KEEP` in `scripts/backup.py`, and `NEXT_PUBLIC_BACKUPS_KEPT_FOR` with it. They also still hold what people delete from now on. Once you are sure of the restored database, drop the tables in the branch with `_old_`, and look twice that it is that branch: the others do not lose them.

### What can cost money

Only the chat model costs more the more it is used. The others are on free plans, which stop instead of sending a bill.

| What | Can it cost anything? | What happens at its limit | Where to look or to set it |
|---|---|---|---|
| Vercel, Hobby | no | [the site is paused, and stays so until you act](https://vercel.com/docs/functions/usage-and-pricing#what-happens-when-a-hobby-team-exceeds-its-fluid-compute-allowance). The one to keep an eye on is the 4 hours of processor time a month | **Usage**; mails under **Settings ▸ My Notifications**. This plan has no spending limit to set, and is for personal or non-commercial use |
| Neon, Free | no | the database [stops until the next month](https://neon.com/docs/introduction/plans): 100 compute hours, 1 GB, 5 GB sent | **Usage** in Neon |
| The mail service | not on a free plan | it takes no more mail that day | `RAG_LIMITS__SIGN_UP_CODES_PER_DAY`, `RAG_LIMITS__WELCOME_MAILS_PER_DAY` (one to each new account) and `RAG_LIMITS__RESET_MAILS_PER_DAY` are 200 each, and new findings by mail add `RAG_LIMITS__NEWSLETTER_CONFIRM_MAILS_PER_DAY` (30) and `RAG_NEWSLETTER__MAILS_A_DAY` (50): together they have to stay below what yours allows |
| GitHub | not for a public repository | | the workflows here keep no files, which could cost |
| The domain | its yearly fee | the site is gone if it is not renewed | at the registrar: automatic renewal |
| **The chat model** | **yes, by use** | see below | see below |

**The hard ceiling for the chat model is the spending limit at its provider.** Nothing in this code can take its place. With `anthropic` it is [**Spend limits** in the console](https://platform.claude.com/docs/en/api/rate-limits#spend-limits), where credit is also [bought in advance](https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage): with **auto-reload** off, what was bought is all there is to spend.

What the site itself holds to:

- **Always:** 20 questions a minute and 300 a day for each account (`RAG_LIMITS__QUESTIONS`, `RAG_LIMITS__QUESTIONS_PER_DAY`), but not for the admin. That is a limit for one account and none for all of them.
- **Where `RAG_PIPELINES__ENABLED` is on:** a budget for everyone together, the admin too. On a hosted server that is 100 calls and 200,000 tokens a day, of which one account can have 30 calls for its questions and 10 for measuring (`RAG_CHAT_BUDGET__CALLS_PER_DAY`, `…__TOKENS_PER_DAY`, `…__QUESTIONS_PER_ACCOUNT_PER_DAY`, `…__MEASURING_PER_ACCOUNT_PER_DAY`; `src/api/hosted.py` sets them, `src/chat_desk.py` keeps to them). At the list price of `claude-sonnet-5-6` in `src/providers/prices.py`, 200,000 tokens cost 2 dollars if every one of them is written and none read, so a month costs at most about 62. Answers that are under way when the day's tokens run out can go a little over. If you change the model or a number, work it out again.
- **Where it is off, there is no such budget.** Then only the limits for each account hold, and the one at the provider.
- **Preview builds** have a budget of their own, since they count in their own part of the database. If `RAG_LLM_KEY` is set for previews too, they spend from the same account.

**What the watching takes.** Each look at the server may have to start it, which took about 12 seconds of processor time on our test server, and wakes the database for five minutes at least. Four looks a day come to 24 minutes of the 4 hours a month, and to 2.5 of the 100 compute hours, if the server is asleep each time. Every ten minutes it would be 14 hours and 91 compute hours, and Vercel would pause the site. So do not let `watch.yml` ask the server much more often on these plans. The pages come from Vercel's cache and take none of it. The nightly copy keeps the live database and two copies awake for some minutes each, which is about 2 compute hours a month.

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
| The Files page says the stored files could not be opened | The admin sees the reason there. Fix it and restart, or, as the admin, delete all files and add them again. The admin's "Delete all files" keeps what other accounts have where it can still be read; a member's takes only what can be read to be theirs |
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
