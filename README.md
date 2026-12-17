# AIJobFinder

A lightweight job discovery and matching MVP using **Cloudflare Workers + D1 + static assets**. No Supabase account or paid AI API is required.

## What works

- Stores candidate preferences, jobs, matches and discovery history in Cloudflare D1.
- Fetches public job listings from Arbeitnow and Jobicy by default; supports permitted RSS, Atom and JSON feeds.
- Normalizes and deduplicates listings, extracts technical skills and calculates transparent match scores.
- Shows connected hosting, database, dashboard assets and job-source endpoints in the dashboard.
- Supports selectable job-feed portals, keyword search, match-score filtering, manual discovery, daily scheduled discovery and persistent light/dark themes.
- Imports public Naukri job listings through the Apify Actor API, then stores and ranks them in Cloudflare D1 alongside other selected sources. Naukri does not publish a general public job-search API; this integration uses a third-party data provider for public listings only.
- Keeps original job links and source attribution visible.

**Source coverage:** Arbeitnow is focused mainly on Europe and remote roles. Jobicy provides remote roles with geographic eligibility filters and a seven-day publication window; its public API delays new listings by three hours. Results depend on what those providers currently publish and may not include India-specific onsite vacancies. The dashboard retains source attribution and original Jobicy listing URLs. Public synchronization is limited to once per day by the app's scheduled run. The app does not log in to job portals, bypass restrictions, or scrape pages that prohibit automated access.

## Stack

- Cloudflare Workers
- Cloudflare D1 (SQLite)
- Worker static assets
- Wrangler CLI

## Deployment

The GitHub Actions workflow `.github/workflows/deploy-cloudflare.yml` provisions/finds D1, applies migrations, configures the Worker secret and deploys the dashboard on every push to `main`.

Required GitHub Actions secrets:
- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `APP_API_KEY`
- `APIFY_API_TOKEN` (optional until Naukri is enabled)

Add `APIFY_API_TOKEN` as a GitHub Actions secret to enable Naukri imports. After adding or changing this secret, trigger a fresh deployment (a new push to `main`) so the Worker receives the latest value. The deployment workflow copies it into the Worker as a secret; it is never exposed to the browser. The Naukri provider is the Apify Actor `data-for-agents/naukri-jobs-scraper`, configured for saved job titles/skills, locations, experience, newest-first results and a 40-job cap per run. The Actor currently lists $0.35 per 1,000 jobs; Apify platform usage or plan charges may also apply. Review the Actor's terms, output and current pricing before use.

The Worker is configured with two default public job sources in `wrangler.toml`. They can be overridden using the comma-separated `DISCOVERY_FEEDS` variable. Only use HTTPS feeds/APIs that permit automated access.

## Connected services

The dashboard's **Connected services & job sources** panel reports:
- Hosting: Cloudflare Workers
- Database: Cloudflare D1 through the `DB` binding
- Static dashboard: Cloudflare Worker Assets through the `ASSETS` binding
- Job sources: configured public feed/API hosts

No Supabase URL, key or external database is used.

## Preferences and discovery

Preferences are stored in the singleton `job_preferences` row in D1. Click **Discover now** to fetch the sources and calculate scores against saved job titles, skills and locations. The jobs page initially shows all fetched jobs; use the score selector and keyword box to narrow the list. The schedule can be set to daily for the configured 06:00 IST Cron trigger.

Write endpoints require `APP_API_KEY`, entered in the dashboard when saving preferences or running discovery. The key is kept in page memory only and is never stored in browser local storage.

## API

- `GET /api/health`
- `GET /api/status` — connected services and source endpoints
- `GET /api/preferences`
- `PUT /api/preferences` — requires `x-api-key`
- `POST /api/discover` — requires `x-api-key`; accepts `{"selectedSources":["naukri"]}` or any combination of `naukri`, `arbeitnow`, and `jobicy`
- `GET /api/jobs?minScore=0`
- `GET /api/runs`

## Security

- D1 is accessed server-side; no database credential is exposed to the browser.
- Never store portal passwords, cookies or MFA secrets in this app.
- Never commit API keys or `.dev.vars`.
- Job descriptions are untrusted external content and are rendered as escaped text.
