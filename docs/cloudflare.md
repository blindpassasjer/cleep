# Deploying Cleep on Cloudflare (free plan)

Cleep can run on Cloudflare's free plan as an alternative to Docker: one Worker serves the app,
D1 holds the database, and a Durable Object per user holds attachments. Nothing needs a card on
the account. The Docker/Postgres setup is unchanged and stays
the main way to self-host; this is for when you'd rather not run a server at all.

| Piece | Docker | Cloudflare |
|---|---|---|
| Server | Node + Express | the same Express app inside a Worker (`server/worker.ts`) |
| Database | Postgres | D1 (SQLite), migrations in `server/db/migrations-sqlite` |
| Attachments | `ATTACHMENTS_DIR` on disk | 1 MB chunks in a SQLite Durable Object per user (or R2, optional) |
| Frontend | served by Express | Workers static assets (`dist/`, headers in `public/_headers`) |
| Rate limits | in memory | Workers Rate Limiting bindings |
| Trash purge | hourly timer | hourly Cron Trigger |
| Passwords and note locks | bcrypt / scrypt | PBKDF2-SHA256, 50,000 iterations |

## What you need

- A Cloudflare account. Everything below fits the free plan, with no payment method needed.
- Node 22 or later, and this repository.

## First deploy

### One click (Deploy to Cloudflare)

Use the **Deploy to Cloudflare** button in the README. Cloudflare copies this repository to your
GitHub account, creates the Worker, the D1 database and the Durable Object, and asks for the three
secrets: `SESSION_SECRET` (a long random string, e.g. `openssl rand -hex 32`), `ADMIN_EMAIL` and
`ADMIN_PASSWORD` (the first admin account). When the build finishes, open the `*.workers.dev` URL
and log in with that email and password. Every push to your copy's `main` deploys again.

### From the dashboard, connected to your fork (Workers Builds)

1. Fork this repository.
2. **Workers & Pages → Create → Import a repository**, pick your fork, and name the Worker `cleep`
   (it must match `name` in `wrangler.jsonc`). Build command `npm run build`, deploy command
   `npx wrangler deploy`. Turn off builds for non-production branches: a preview would share the
   production database.
3. After the first build, open the Worker's **Settings → Variables and Secrets** and add the three
   secrets `SESSION_SECRET`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` (see above).
4. Open the `*.workers.dev` URL and log in with that email and password.

The D1 database is created on the first deploy; `wrangler.jsonc` deliberately has no
`database_id`. To use a database you already have, add its `database_id` there.

### From your computer, with Wrangler

```sh
npm install
npx wrangler login

# Secrets (prompted for; never put them in wrangler.jsonc)
npx wrangler secret put SESSION_SECRET    # a long random string, e.g. `openssl rand -hex 32`
npx wrangler secret put ADMIN_EMAIL       # the first admin account,
npx wrangler secret put ADMIN_PASSWORD    # created on the first request

npm run cf:deploy
```

`npm run cf:deploy` builds the frontend, creates the D1 database if it doesn't exist yet (Wrangler
writes its ID into `wrangler.jsonc`), and deploys the Worker. If `wrangler secret put` complains
that the Worker doesn't exist yet, run `npm run cf:deploy` first and set the secrets afterwards.
Wrangler prints the app's `*.workers.dev` URL. Log in with the admin email and password; you can
remove those two secrets afterwards (`npx wrangler secret delete ADMIN_PASSWORD`).

In every case the Worker applies database migrations itself on its first request, so nothing else
needs D1 permissions.

There is also a manual **Deploy to Cloudflare** GitHub Actions workflow
(`.github/workflows/deploy-cloudflare.yml`) that needs `CLOUDFLARE_API_TOKEN` (the *Edit
Cloudflare Workers* template plus *D1: Edit*) and `CLOUDFLARE_ACCOUNT_ID` as repository secrets.

## Updating

Push to `main` (Workers Builds) or run `npm run cf:deploy` again. New migrations are applied by the
Worker on its first request; they only ever add to the schema.

## Running it locally

```sh
cp .dev.vars.example .dev.vars   # then fill in the local secrets
npm run cf:dev                   # build and start on http://localhost:8787
```

`npm run test:d1` runs the server test suite against local D1 and R2 instead of Postgres.

## Free-plan limits that matter

| Limit | What it means for Cleep |
|---|---|
| 10 ms of CPU per request | Fine for normal use. A login costs about 8 ms (PBKDF2), so passwords use PBKDF2 here instead of bcrypt. `PASSWORD_HASH_ITERATIONS` tunes it (max 100,000). |
| 100,000 requests a day | Static files don't count; each API call does. Plenty for a household. |
| D1: 5 GB per account, 500 MB per database, 5 million rows read a day | Notes are small; this is thousands of notes with room to spare. |
| Durable Objects: 5 GB stored, 100,000 rows written a day | Photos, videos and recordings, as 1 MB rows. Uploads are capped at 25 MB each (`ATTACHMENT_MAX_MB`), since every piece passes through the Worker. |
| 128 MB of memory | Locking a note encrypts its attachments in memory, so notes with attachments over 8 MB can't be locked here (`LOCK_ATTACHMENT_MAX_MB`). |

Export and Google Keep import run in the browser on both deployments, so they aren't affected by
these limits.

## Using R2 for attachments instead

R2 gives 10 GB free and lets uploads go up to 100 MB, streamed straight from the request into the
bucket, but Cloudflare only enables it once the account has a payment method. To switch, enable R2
in the dashboard and add this to `wrangler.jsonc` (the Worker uses R2 whenever it's bound):

```jsonc
"r2_buckets": [{ "binding": "ATTACHMENTS", "bucket_name": "cleep-attachments" }]
```

Files already stored in Durable Objects are not moved over, so switch before uploading anything.
Give `Workers R2 Storage: Edit` to the API token too.

## Differences from Docker

- Passwords are hashed with PBKDF2 instead of bcrypt, and note locks derive their key with PBKDF2
  instead of scrypt. A database can't move between the two kinds of deployment as-is: Cloudflare
  can't check bcrypt hashes, so users moved from Docker would need an admin to reset their
  password.
- Link previews are fetched with `fetch()`. Workers have no route into a private network, so the
  DNS pinning that guards the Docker server against SSRF isn't needed; the URL checks (http(s),
  default ports, no private IP literals or `localhost`) still apply.
- Rate limits are counted per Cloudflare location and are eventually consistent.
- There's no `TRUST_PROXY`: the client IP comes from `CF-Connecting-IP`.

## Configuration

Set in `vars` in `wrangler.jsonc` (defaults are also built into `server/worker.ts`):

| Variable | Default | |
|---|---|---|
| `PASSWORD_HASH` | `pbkdf2` | Leave as is; bcrypt can't run in a Worker. |
| `PASSWORD_HASH_ITERATIONS` | `50000` | PBKDF2 iterations for passwords and note locks (10,000 to 100,000). |
| `LOCK_ATTACHMENT_MAX_MB` | `8` | Largest attachment a lockable note may have. |
| `ATTACHMENT_MAX_MB` | `25` (`100` with R2) | Largest upload. |
| `COOKIE_SECURE` | `true` | Workers are always served over HTTPS. |
| `CLIENT_IP_HEADER` | `cf-connecting-ip` | |

Secrets: `SESSION_SECRET` (required), `ADMIN_EMAIL` and `ADMIN_PASSWORD` (to create the first admin).
The rate-limit ceilings are set per binding under `ratelimits` in `wrangler.jsonc`.
