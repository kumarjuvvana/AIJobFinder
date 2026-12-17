# AIJobFinder

A lightweight job discovery and matching MVP using **Cloudflare Workers + D1 + static assets**. No Supabase account or paid AI API is required.

## What works in this MVP

- Stores candidate job preferences in Cloudflare D1.
- Collects jobs from configured public RSS/Atom/JSON feeds that permit automated access.
- Normalizes and deduplicates jobs by source URL.
- Extracts a baseline set of technical skills.
- Calculates transparent skills/title/experience/location matching scores.
- Saves jobs, matches and discovery run history in D1.
- Serves a responsive dashboard from the same Worker.
- Supports manual discovery and a daily 6 AM IST Cron trigger (only runs when schedule is set to daily).

**Portal limitation:** Naukri does not provide a general public job-search API. The MVP does not log in to Naukri, bypass restrictions, or scrape pages that prohibit automated access. Configure permitted public feeds first. Add portal adapters only where an authorized interface/feed is available. Apply links open the source posting; login and final submission remain user-controlled.

## Stack

- Cloudflare Workers (Node.js-compatible runtime)
- Cloudflare D1 (SQLite database)
- Worker static assets (dashboard)
- Wrangler CLI
- Optional Cloudflare R2 can be added later for private resume/document storage; it is not required for job discovery.

## First-time Cloudflare setup

Prerequisites: Node.js 20+ and a Cloudflare account.

1. Clone this repository and install dependencies:
   ```bash
   npm install
   ```
2. Create the D1 database:
   ```bash
   npx wrangler d1 create aijobfinder-db
   ```
3. Copy the returned database ID into `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.
4. Apply the schema:
   ```bash
   npm run db:migrate:remote
   ```
5. Create a strong API key and configure it as a Worker secret:
   ```bash
   npx wrangler secret put APP_API_KEY
   ```
6. Add permitted feed URLs as a Worker variable named `DISCOVERY_FEEDS` in Cloudflare dashboard, or in local `.dev.vars`. Use HTTPS URLs only.
7. Run locally:
   ```bash
   cp .dev.vars.example .dev.vars
   npm run db:migrate:local
   npm run dev
   ```
8. Deploy:
   ```bash
   npm run deploy
   ```

The dashboard is served by the Worker. The D1 binding is named `DB`. No Supabase URL, key, SQL editor or external database is needed.

## Preferences

The dashboard edits job titles, skills, locations, work modes, experience, salary range, match threshold and schedule. Preferences are stored in the singleton `job_preferences` D1 row. They are the system's source of truth and are independent of Naukri or any other portal.

Default schedule is manual. Change it to daily to enable the scheduled discovery run at 06:00 India time. Configure `DISCOVERY_FEEDS` with one or more permitted HTTPS RSS/Atom/JSON feeds.

## API

- `GET /api/health`
- `GET /api/preferences`
- `PUT /api/preferences` (requires `x-api-key`)
- `POST /api/discover` (requires `x-api-key`)
- `GET /api/jobs?minScore=75`
- `GET /api/runs`

## Matching model

- skills overlap: 50%
- role/title relevance: 20%
- experience fit: 20%
- location/work-mode fit: 10%

This is an explainable baseline, not an AI hiring prediction. Tune the preferences and threshold in the dashboard.

## Add another source

Implement a source adapter in `src/sources/` that returns normalized job objects with title, url, description, company, location and published_at. Register its permitted feed/interface through `DISCOVERY_FEEDS` or a future source registry. Never bypass login, CAPTCHA, MFA, rate limits, robots directives or portal terms.

## Security

- D1 is accessed server-side through the Worker binding; no database credential is exposed to the browser.
- Write/discovery endpoints require `APP_API_KEY`.
- Never store portal passwords, cookies or MFA secrets in this app.
- Job descriptions are untrusted external content and must not be treated as instructions.
- Do not commit `.dev.vars` or secrets.

## Automated GitHub Actions deployment (recommended)

The repository includes `.github/workflows/deploy-cloudflare.yml`. After the one-time secrets setup below, every push to `main` and a manual workflow dispatch will:
- Find or create the Cloudflare D1 database `aijobfinder-db`.
- Apply the checked-in D1 migrations.
- Set the Worker `APP_API_KEY` secret.
- Deploy the Worker and static dashboard.

### One-time setup

1. In Cloudflare, create an API token with **Account / D1 / Edit** and **Account / Workers Scripts / Edit** permissions, scoped to the account that will host AIJobFinder. Keep the token private.
2. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `CLOUDFLARE_API_TOKEN` — the Cloudflare API token.
   - `CLOUDFLARE_ACCOUNT_ID` — the Cloudflare account ID.
   - `APP_API_KEY` — a long, random application key (generate it locally; do not put it in source code or chat).
3. Under **Settings → Secrets and variables → Actions → Variables**, optionally add:
   - `CLOUDFLARE_WORKERS_SUBDOMAIN` — the account's workers.dev subdomain, used for the workflow's post-deploy health check.
   - `DISCOVERY_FEEDS` is not required for deployment. To configure feeds, add it later as a Worker variable in the Cloudflare dashboard; use only permitted HTTPS RSS/Atom/JSON feeds.
4. Open **Actions → Deploy AIJobFinder to Cloudflare → Run workflow**. The workflow provisions D1 if needed, migrates it and deploys the Worker.

The API token and account ID are read only from GitHub Actions secrets. The workflow does not print the token. If the health-check variable is omitted, deployment still completes, but the automatic URL health check is skipped. The deployed URL follows `https://ai-job-finder.<workers.dev-subdomain>.workers.dev`.

**Security note:** Never paste the Cloudflare API token or `APP_API_KEY` into a chat, issue, commit, or source file. If a token is exposed, revoke it in Cloudflare and create a replacement.
