# AIJobFinder

A lightweight job discovery and matching MVP built with Node.js, static HTML/CSS/JS, Cloudflare Workers/Cron, and Supabase.

## MVP scope

- Candidate job preferences are stored in Supabase (not sourced from Naukri on every run).
- Public job sources are pluggable adapters. The included demo adapter uses configured public RSS/JSON feeds; it does not log in to Naukri or bypass access controls.
- Deterministic skill/experience matching works without a paid AI API.
- Jobs and match results are persisted in Supabase.
- Dashboard displays results and allows editing search preferences.
- A manual "Discover now" endpoint and scheduled Cron trigger are included.

**Portal caveat:** Discovery works only for configured feeds/pages that permit automated access. Naukri may restrict automated collection and does not expose a general public search API. The Naukri adapter is intentionally an integration placeholder until an authorized feed/interface is configured. Apply links open the portal; login and final submission remain user-controlled.

## Stack

- Cloudflare Worker (Node.js-compatible module worker)
- Static dashboard served by Worker
- Supabase PostgreSQL via REST
- No mandatory paid LLM/API
- Optional Supabase Storage for resume files (later phase)

## Setup

1. Create a Supabase project.
2. Run `supabase/migrations/001_initial_schema.sql` in Supabase SQL Editor.
3. In Worker settings add secrets:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (server-side secret only; never expose in browser)
4. Configure Worker variables:
   - `APP_API_KEY`: random long value required by manual API endpoints
   - `DISCOVERY_FEEDS`: comma-separated HTTPS RSS/Atom/JSON feed URLs that permit automated access
5. Install Wrangler: `npm install`
6. Run locally: `npm run dev`
7. Deploy: `npm run deploy`

The browser dashboard calls same-origin API endpoints. The Worker holds the Supabase service key. Do not commit `.dev.vars`; use `.dev.vars.example` as a template.

## Preferences

Edit job titles, skills, locations, work modes, experience range, salary expectations, match threshold and daily schedule in the dashboard. These values are persisted in `job_preferences` and are independent of any single job portal.

## API

- `GET /api/health`
- `GET /api/preferences`
- `PUT /api/preferences` (requires `x-api-key`)
- `POST /api/discover` (requires `x-api-key`)
- `GET /api/jobs?minScore=75`
- `GET /api/runs`

## Matching

Initial weighted score:
- skills overlap: 50%
- role/title relevance: 20%
- experience fit: 20%
- location/work-mode fit: 10%

A configured minimum score controls dashboard recommendations. This is a transparent baseline, not an AI hiring prediction.

## Current source behavior

The RSS adapter supports RSS/Atom feeds and a simple JSON feed shape. It extracts title, link, description/summary and publication date. Feeds should be verified as permitted for automated access. Add other portals by implementing the `JobSource` interface in `src/sources/`.

## Security

- Keep Supabase service-role key only in Worker secrets.
- Set Row Level Security for any tables accessed directly from a browser. This MVP accesses data through the Worker only.
- Use a high-entropy API key for write/discovery endpoints.
- Do not store Naukri passwords, session cookies, or MFA secrets.
- Treat job descriptions as untrusted external content.
