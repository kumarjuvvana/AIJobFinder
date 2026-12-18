import { calculateMatch } from "./matcher.js";
import { resolveLocations } from "./locations.js";
import { fetchFeed } from "./sources/rss.js";
import { startNaukriRun, getNaukriRun, getNaukriItems, TERMINAL_STATUSES } from "./sources/naukri.js";

// No built-in feeds: Arbeitnow/Jobicy are European/worldwide-remote boards. Add Indian feeds via DISCOVERY_FEEDS if needed.
const DEFAULT_FEEDS = [];
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const authorized = (request, env) => Boolean(env.APP_API_KEY) && request.headers.get("x-api-key") === env.APP_API_KEY;
const getFeedSources = env => {
  const configured = (env.DISCOVERY_FEEDS || "").split(",").map(x => x.trim()).filter(Boolean);
  return (configured.length ? configured : DEFAULT_FEEDS).slice(0, 8).map(feed => {
    const host = new URL(feed).hostname.replace(/^www\./, "");
    const id = host.includes("arbeitnow") ? "arbeitnow" : host.includes("jobicy") ? "jobicy" : "custom-" + host.replace(/[^a-z0-9]+/g, "-");
    return { id, name: host, host, url: feed };
  });
};
const getFeeds = env => getFeedSources(env).map(source => source.url);
const DEFAULT_PREFERENCES = {
  id: 1,
  job_titles: ["Senior .NET Developer", "Full Stack Developer", "Technical Lead"],
  skills: [".NET", "C#", "ASP.NET Core", "Angular", "Node.js", "SQL Server", "Microservices"],
  locations: ["Hyderabad", "Vijayawada", "Bengaluru", "Chennai"],
  work_modes: ["remote", "hybrid", "onsite"],
  experience_years: 18,
  min_match_score: 60,
  schedule: "manual",
  salary_min: null,
  salary_max: null
};
function requireDb(env) {
  if (!env.DB) throw new Error("Cloudflare D1 binding DB is missing. Configure the D1 database binding.");
  return env.DB;
}
function parsePreferences(row) {
  return { ...row, job_titles: JSON.parse(row.job_titles || "[]"), skills: JSON.parse(row.skills || "[]"),
    locations: JSON.parse(row.locations || "[]"), work_modes: JSON.parse(row.work_modes || "[]") };
}
async function getPreferences(db) {
  let row = await db.prepare("SELECT * FROM job_preferences WHERE id = 1").first();
  if (!row) {
    await savePreferences(db, DEFAULT_PREFERENCES);
    row = await db.prepare("SELECT * FROM job_preferences WHERE id = 1").first();
  }
  return parsePreferences(row);
}
async function savePreferences(db, data) {
  const row = await db.prepare("SELECT * FROM job_preferences WHERE id = 1").first();
  const current = row ? parsePreferences(row) : DEFAULT_PREFERENCES;
  const value = { ...current, ...data };
  await db.prepare(`INSERT INTO job_preferences
    (id, job_titles, skills, locations, work_modes, experience_years, min_match_score, schedule, salary_min, salary_max, updated_at)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET job_titles=excluded.job_titles, skills=excluded.skills, locations=excluded.locations,
      work_modes=excluded.work_modes, experience_years=excluded.experience_years, min_match_score=excluded.min_match_score,
      schedule=excluded.schedule, salary_min=excluded.salary_min, salary_max=excluded.salary_max, updated_at=datetime('now')`)
    .bind(JSON.stringify(value.job_titles), JSON.stringify(value.skills), JSON.stringify(value.locations), JSON.stringify(value.work_modes),
      Number(value.experience_years), Number(value.min_match_score), value.schedule, value.salary_min ?? null, value.salary_max ?? null).run();
  return value;
}
function extractSkills(text) {
  const source = text.toLowerCase();
  return [".NET","C#","ASP.NET Core","Angular","Node.js","SQL Server","Microservices","Azure","AWS","Docker","Kubernetes","Java","Python","React","JavaScript","TypeScript","REST API","Git"]
    .filter(skill => source.includes(skill.toLowerCase()));
}
function normalizeJob(item) {
  let url;
  try { url = new URL(item.url || item.job_url || item.apply_url); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol)) return null;
  const description = (item.description || "").slice(0, 12000);
  const dateValue = item.published_at || item.posted_at || item.posted_date || null;
  const published = dateValue && !Number.isNaN(Date.parse(dateValue)) ? new Date(dateValue).toISOString() : null;
  const years = value => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  let applyUrl = null;
  try { const a = new URL(item.apply_url); if (["https:", "http:"].includes(a.protocol)) applyUrl = a.toString(); } catch {}
  const workMode = item.work_mode || (/remote|wfh/i.test((item.location || "") + " " + description) ? "remote" : null);
  return {
    title: (item.title || "Untitled job").slice(0, 300), company: item.company || null, location: item.location || null,
    work_mode: workMode === "office" ? "onsite" : workMode, // the portal says "office"; preferences say "onsite"
    experience_min: years(item.experience_min), experience_max: years(item.experience_max),
    experience_text: item.experience_text || null, salary_text: item.salary_text || null, apply_url: applyUrl,
    description, source_name: item.source || url.hostname, source_url: url.toString(), published_at: published,
    skills: [...new Set([...(Array.isArray(item.skills) ? item.skills : []), ...extractSkills((item.title || "") + " " + description)])]
  };
}

const MAX_IMPORT_PER_CALL = 300;
const STALE_RUN_MS = 20 * 60 * 1000;
const ACTIVE = ["running", "importing"];

async function importJobs(db, preferences, rawJobs) {
  const candidates = [...new Map(rawJobs.map(normalizeJob).filter(Boolean).map(job => [job.source_url, job])).values()].slice(0, MAX_IMPORT_PER_CALL);
  const dismissed = new Set();
  for (let i = 0; i < candidates.length; i += 80) {
    const urls = candidates.slice(i, i + 80).map(job => job.source_url);
    const { results } = await db.prepare(`SELECT source_url FROM dismissed_jobs WHERE source_url IN (${urls.map(() => "?").join(",")})`).bind(...urls).all();
    for (const row of results || []) dismissed.add(row.source_url);
  }
  const unique = candidates.filter(job => !dismissed.has(job.source_url));
  const CHUNK_SIZE = 40;
  let saved = 0;
  // One D1 batch per chunk: upsert the job, then score it by looking its id up from source_url.
  for (let offset = 0; offset < unique.length; offset += CHUNK_SIZE) {
    const statements = [];
    for (const job of unique.slice(offset, offset + CHUNK_SIZE)) {
      const match = calculateMatch(job, preferences);
      statements.push(db.prepare(`INSERT INTO jobs
        (title, company, location, work_mode, description, source_name, source_url, published_at, skills,
         experience_min, experience_max, experience_text, salary_text, apply_url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(source_url) DO UPDATE SET title=excluded.title, company=excluded.company,
        location=excluded.location, work_mode=excluded.work_mode, description=excluded.description,
        published_at=excluded.published_at, skills=excluded.skills, experience_min=excluded.experience_min,
        experience_max=excluded.experience_max, experience_text=excluded.experience_text,
        salary_text=excluded.salary_text, apply_url=excluded.apply_url`)
        .bind(job.title, job.company, job.location, job.work_mode, job.description, job.source_name,
          job.source_url, job.published_at, JSON.stringify(job.skills),
          job.experience_min, job.experience_max, job.experience_text, job.salary_text, job.apply_url));
      statements.push(db.prepare(`INSERT INTO job_matches (job_id, score, matched_skills, missing_skills, recommendation, evaluated_at)
        SELECT id, ?, ?, ?, ?, datetime('now') FROM jobs WHERE source_url = ? AND true
        ON CONFLICT(job_id) DO UPDATE SET score=excluded.score, matched_skills=excluded.matched_skills,
        missing_skills=excluded.missing_skills, recommendation=excluded.recommendation, evaluated_at=datetime('now')`)
        .bind(match.score, JSON.stringify(match.matched_skills), JSON.stringify(match.missing_skills), match.recommendation, job.source_url));
      saved += 1;
    }
    await db.batch(statements);
  }
  return saved;
}

// Scores depend on the preferences, so recompute every stored job when they change.
async function rescoreAll(db, preferences) {
  const CHUNK = 25;
  let lastId = 0;
  for (;;) {
    const { results } = await db.prepare(`SELECT id, title, location, work_mode, description, skills, experience_min, experience_max
      FROM jobs WHERE id > ? ORDER BY id LIMIT ${CHUNK}`).bind(lastId).all();
    if (!results?.length) return;
    await db.batch(results.map(row => {
      const match = calculateMatch({ ...row, skills: JSON.parse(row.skills || "[]") }, preferences);
      return db.prepare(`INSERT INTO job_matches (job_id, score, matched_skills, missing_skills, recommendation, evaluated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(job_id) DO UPDATE SET score=excluded.score, matched_skills=excluded.matched_skills,
        missing_skills=excluded.missing_skills, recommendation=excluded.recommendation, evaluated_at=datetime('now')`)
        .bind(row.id, match.score, JSON.stringify(match.matched_skills), JSON.stringify(match.missing_skills), match.recommendation);
    }));
    lastId = results[results.length - 1].id;
  }
}

const getRun = (db, id) => db.prepare("SELECT * FROM discovery_runs WHERE id = ?").bind(id).first();

async function startDiscovery(env, selected) {
  const db = requireDb(env), started = new Date().toISOString();
  const preferences = await getPreferences(db);
  const feeds = getFeedSources(env).filter(source => selected.includes(source.id));
  const wantsNaukri = selected.includes("naukri");
  const inserted = await db.prepare(`INSERT INTO discovery_runs (started_at, source_count, status, selected_sources) VALUES (?, ?, 'running', ?)`)
    .bind(started, feeds.length + (wantsNaukri ? 1 : 0), JSON.stringify(selected)).run();
  const runId = inserted.meta.last_row_id;
  const raw = [], errors = [];
  const results = await Promise.all(feeds.map(async source => {
    try {
      if (new URL(source.url).protocol !== "https:") throw new Error("Only HTTPS feeds are allowed");
      return { feed: source.url, jobs: await fetchFeed(source.url) };
    } catch (error) { return { feed: source.url, error: error.message }; }
  }));
  for (const result of results) { if (result.error) errors.push({ feed: result.feed, error: result.error }); else raw.push(...result.jobs); }
  const saved = raw.length ? await importJobs(db, preferences, raw) : 0;
  let providerRunId = null, datasetId = null;
  if (wantsNaukri) {
    try { const run = await startNaukriRun(env, preferences); providerRunId = run.runId; datasetId = run.datasetId; }
    catch (error) { errors.push({ feed: "Naukri", error: error.message }); }
  }
  const status = providerRunId ? "running" : (errors.length && !saved ? "failed" : "completed");
  await db.prepare(`UPDATE discovery_runs SET fetched_count=?, saved_count=?, error_summary=?, status=?, provider_run_id=?, provider_dataset_id=?, finished_at=? WHERE id=?`)
    .bind(raw.length, saved, JSON.stringify(errors), status, providerRunId, datasetId, status === "running" ? null : new Date().toISOString(), runId).run();
  return getRun(db, runId);
}

// Checks the portal provider once; imports the results when it has finished. Safe to call repeatedly.
async function advanceRun(env, runId) {
  const db = requireDb(env);
  const run = await getRun(db, runId);
  if (!run || run.status !== "running") return run;
  const errors = JSON.parse(run.error_summary || "[]");
  const stale = Date.now() - Date.parse(run.started_at) > STALE_RUN_MS;
  let info = { status: "RUNNING", datasetId: run.provider_dataset_id };
  if (run.provider_run_id && !stale) {
    try { info = await getNaukriRun(env, run.provider_run_id); } catch { return run; } // transient error: poll again later
    if (!TERMINAL_STATUSES.includes(info.status)) return run;
  }
  const claim = await db.prepare("UPDATE discovery_runs SET status='importing' WHERE id = ? AND status = 'running'").bind(runId).run();
  if (!claim.meta.changes) return getRun(db, runId);
  let fetched = run.fetched_count, saved = run.saved_count;
  try {
    if (stale) throw new Error("Naukri provider did not finish within 20 minutes.");
    if (info.status !== "SUCCEEDED") throw new Error("Naukri provider run ended with status " + info.status + ".");
    const result = await getNaukriItems(env, info.datasetId || run.provider_dataset_id);
    if (result.errors.length) errors.push({ feed: "Naukri", error: [...new Set(result.errors)].join("; ") });
    fetched += result.jobs.length;
    saved += await importJobs(db, await getPreferences(db), result.jobs);
  } catch (error) { errors.push({ feed: "Naukri", error: error.message }); }
  await db.prepare(`UPDATE discovery_runs SET status=?, fetched_count=?, saved_count=?, error_summary=?, finished_at=? WHERE id=?`)
    .bind(saved ? "completed" : "failed", fetched, saved, JSON.stringify(errors), new Date().toISOString(), runId).run();
  return getRun(db, runId);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const parseJob = row => ({
  id: row.id, title: row.title, company: row.company, location: row.location, work_mode: row.work_mode,
  source_name: row.source_name, source_url: row.source_url, apply_url: row.apply_url || row.source_url,
  published_at: row.published_at, created_at: row.created_at,
  experience_text: row.experience_text || null, salary_text: row.salary_text || null, application_status: row.application_status || null,
  skills: JSON.parse(row.skills || "[]"),
  ...(row.description !== undefined ? { description: row.description } : { snippet: row.snippet }),
  match: row.score === null || row.score === undefined ? null : { score: row.score, matched_skills: JSON.parse(row.matched_skills || "[]"),
    missing_skills: JSON.parse(row.missing_skills || "[]"), recommendation: row.recommendation }
});
const JOB_FIELDS = "j.id, j.title, j.company, j.location, j.work_mode, j.source_name, j.source_url, j.apply_url, j.experience_text, j.salary_text, j.published_at, j.skills, j.created_at, m.score, m.matched_skills, m.missing_skills, m.recommendation, a.status AS application_status";
const JOB_JOINS = "FROM jobs j LEFT JOIN job_matches m ON m.job_id = j.id LEFT JOIN applications a ON a.job_id = j.id";

// SQL conditions that keep only jobs fitting the saved preferences: preferred locations, work modes and experience.
function preferenceClauses(preferences) {
  const clauses = [], bindings = [];
  const { terms } = resolveLocations(preferences.locations);
  if (terms.length) {
    const remoteOk = (preferences.work_modes || []).includes("remote");
    clauses.push("(" + terms.map(() => "LOWER(j.location) LIKE ? ESCAPE '\\'").join(" OR ") +
      (remoteOk ? " OR (j.work_mode = 'remote' AND LOWER(j.location) LIKE '%india%')" : "") + ")");
    for (const term of terms) bindings.push("%" + term.replace(/[\\%_]/g, "\\$&") + "%");
  }
  const modes = [...new Set((preferences.work_modes || []).map(m => m === "office" ? "onsite" : m).filter(m => ["remote", "hybrid", "onsite"].includes(m)))];
  if (modes.length && modes.length < 3) {
    const list = modes.flatMap(m => m === "onsite" ? ["onsite", "office"] : [m]);
    clauses.push(`(j.work_mode IS NULL OR j.work_mode IN (${list.map(() => "?").join(",")}))`);
    bindings.push(...list);
  }
  const years = Number(preferences.experience_years || 0);
  if (years > 0) { clauses.push("(j.experience_min IS NULL OR (j.experience_min <= ? AND COALESCE(j.experience_max, 99) >= ?))"); bindings.push(years, years); }
  return { clauses, bindings };
}

// WHERE clause shared by listing and bulk delete, so "everything matching this filter" means the same in both.
async function jobFilter(db, params) {
  const clauses = ["COALESCE(m.score, 0) >= ?"], bindings = [Number(params.get("minScore")) || 0];
  const q = (params.get("q") || "").trim().slice(0, 100);
  if (q) {
    const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
    clauses.push("(" + ["j.title", "j.company", "j.location", "j.skills", "j.description"].map(col => `${col} LIKE ? ESCAPE '\\'`).join(" OR ") + ")");
    bindings.push(like, like, like, like, like);
  }
  const source = (params.get("source") || "").trim();
  if (source) { clauses.push("j.source_name = ?"); bindings.push(source); }
  const status = (params.get("status") || "").trim();
  if (["shortlisted", "applied", "skipped"].includes(status)) { clauses.push("a.status = ?"); bindings.push(status); }
  const matchPrefs = params.get("prefs") === "1";
  if (matchPrefs) { const pref = preferenceClauses(await getPreferences(db)); clauses.push(...pref.clauses); bindings.push(...pref.bindings); }
  return { where: clauses.join(" AND "), bindings, matchPrefs };
}

// Deletes jobs and remembers their links so discovery does not bring them back. Selecting by filter keeps tracked
// (shortlisted/applied) jobs; jobs picked one by one are deleted as asked.
async function deleteJobs(db, body) {
  const CHUNK = 80;
  let deleted = 0;
  if (Array.isArray(body.job_ids)) {
    const ids = [...new Set(body.job_ids.map(Number).filter(Number.isInteger))].slice(0, 1000);
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK), marks = part.map(() => "?").join(",");
      const out = await db.batch([
        db.prepare(`SELECT count(*) AS n FROM jobs WHERE id IN (${marks})`).bind(...part),
        db.prepare(`INSERT OR IGNORE INTO dismissed_jobs (source_url) SELECT source_url FROM jobs WHERE id IN (${marks})`).bind(...part),
        db.prepare(`DELETE FROM jobs WHERE id IN (${marks})`).bind(...part)
      ]);
      deleted += out[0].results?.[0]?.n || 0;
    }
    return deleted;
  }
  const { where, bindings } = await jobFilter(db, new URLSearchParams(body.filter || {}));
  const pick = `FROM jobs j LEFT JOIN job_matches m ON m.job_id = j.id LEFT JOIN applications a ON a.job_id = j.id WHERE ${where} AND a.job_id IS NULL`;
  const out = await db.batch([
    db.prepare(`SELECT count(*) AS n ${pick}`).bind(...bindings),
    db.prepare(`INSERT OR IGNORE INTO dismissed_jobs (source_url) SELECT j.source_url ${pick}`).bind(...bindings),
    db.prepare(`DELETE FROM jobs WHERE id IN (SELECT j.id ${pick})`).bind(...bindings)
  ]);
  return out[0].results?.[0]?.n || 0;
}

async function listJobs(db, params) {
  const limit = Math.min(100, Math.max(1, Math.floor(Number(params.get("limit"))) || 50));
  const offset = Math.max(0, Math.floor(Number(params.get("offset"))) || 0);
  const { where, bindings, matchPrefs } = await jobFilter(db, params);
  const from = JOB_JOINS;
  const [rows, total, stats, sources] = await db.batch([
    db.prepare(`SELECT ${JOB_FIELDS}, substr(j.description, 1, 320) AS snippet ${from} WHERE ${where}
      ORDER BY COALESCE(m.score, 0) DESC, j.published_at DESC, j.id DESC LIMIT ${limit} OFFSET ${offset}`).bind(...bindings),
    db.prepare(`SELECT count(*) AS total ${from} WHERE ${where}`).bind(...bindings),
    db.prepare(`SELECT count(*) AS total, COALESCE(SUM(m.recommendation = 'recommended'), 0) AS recommended ${from}`),
    db.prepare("SELECT source_name AS name, count(*) AS count FROM jobs GROUP BY source_name ORDER BY count DESC")
  ]);
  const jobs = (rows.results || []).map(parseJob);
  const count = total.results?.[0]?.total ?? 0;
  return { jobs, total: count, limit, offset, has_more: offset + jobs.length < count,
    matching_preferences: matchPrefs,
    stats: { all: stats.results?.[0]?.total ?? 0, recommended: stats.results?.[0]?.recommended ?? 0, sources: sources.results || [] } };
}

async function getJob(db, id) {
  const row = await db.prepare(`SELECT ${JOB_FIELDS}, j.description ${JOB_JOINS} WHERE j.id = ?`).bind(id).first();
  return row ? parseJob(row) : null;
}

function portalOptions(env) {
  return [{ id: "naukri", name: "Naukri", mode: "Apify API", fetch_supported: true, configured: Boolean(env.APIFY_API_TOKEN) },
    ...getFeedSources(env).map(source => ({ id: source.id, name: source.name, mode: "Public feed", fetch_supported: true, configured: true }))];
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) {
        const db = requireDb(env);
        if (url.pathname === "/api/health") return json({ ok: true, service: "AIJobFinder", database: "Cloudflare D1" });
        if (url.pathname === "/api/status") {
          return json({ app: "AI Job Finders", hosting: { provider: "Cloudflare Workers", connected: true },
            database: { provider: "Cloudflare D1", binding: "DB", connected: Boolean(env.DB) },
            dashboard: { provider: "Cloudflare Worker Static Assets", binding: "ASSETS", connected: Boolean(env.ASSETS) },
            job_sources: getFeedSources(env), source_count: getFeedSources(env).length,
            source_mode: (env.DISCOVERY_FEEDS || "").trim() ? "Configured feeds" : "None configured",
            portal_options: portalOptions(env) });
        }
        if (url.pathname === "/api/preferences" && request.method === "GET") return json(await getPreferences(db));
        if (url.pathname === "/api/preferences" && request.method === "PUT") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const data = await request.json();
          const allowed = ["job_titles","skills","locations","work_modes","experience_years","min_match_score","schedule","salary_min","salary_max"];
          const clean = Object.fromEntries(Object.entries(data).filter(([key]) => allowed.includes(key)));
          if (clean.min_match_score !== undefined && (Number(clean.min_match_score) < 0 || Number(clean.min_match_score) > 100)) return json({ error: "min_match_score must be 0-100" }, 400);
          if (clean.schedule && !["daily","manual"].includes(clean.schedule)) return json({ error: "schedule must be daily or manual" }, 400);
          const saved = await savePreferences(db, clean);
          ctx.waitUntil(rescoreAll(db, saved).catch(error => console.error("rescore failed:", error.message)));
          return json(saved);
        }
        if (url.pathname === "/api/applications" && request.method === "GET") {
          const result = await db.prepare(`SELECT j.id, j.title, j.company, j.location, j.source_name, j.source_url, j.apply_url, j.experience_text,
            j.salary_text, a.status, a.updated_at, m.score FROM applications a JOIN jobs j ON j.id = a.job_id
            LEFT JOIN job_matches m ON m.job_id = j.id ORDER BY a.updated_at DESC, j.id DESC LIMIT 200`).all();
          return json((result.results || []).map(r => ({ ...r, apply_url: r.apply_url || r.source_url })));
        }
        if (url.pathname === "/api/applications" && request.method === "PUT") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const body = await request.json().catch(() => ({}));
          const ids = [...new Set((Array.isArray(body.job_ids) ? body.job_ids : []).map(Number).filter(Number.isInteger))].slice(0, 100);
          if (!ids.length) return json({ error: "Select at least one job." }, 400);
          if (!["shortlisted", "applied", "skipped"].includes(body.status)) return json({ error: "status must be shortlisted, applied or skipped" }, 400);
          await db.batch(ids.map(id => db.prepare(`INSERT INTO applications (job_id, status) SELECT id, ? FROM jobs WHERE id = ? AND true
            ON CONFLICT(job_id) DO UPDATE SET status = excluded.status, updated_at = datetime('now')`).bind(body.status, id)));
          return json({ updated: ids.length, status: body.status });
        }
        const appMatch = url.pathname.match(/^\/api\/applications\/(\d+)$/);
        if (appMatch && request.method === "DELETE") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          await db.prepare("DELETE FROM applications WHERE job_id = ?").bind(Number(appMatch[1])).run();
          return json({ removed: Number(appMatch[1]) });
        }
        if (url.pathname === "/api/discover" && request.method === "POST") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const body = await request.json().catch(() => ({}));
          const valid = portalOptions(env).map(p => p.id);
          const selected = (Array.isArray(body.selectedSources) ? body.selectedSources : valid).filter(id => valid.includes(id));
          if (!selected.length) return json({ error: "Select at least one supported job portal." }, 400);
          if (selected.includes("naukri") && !env.APIFY_API_TOKEN) return json({ error: "Naukri integration is not configured. Add APIFY_API_TOKEN as a GitHub Actions secret and redeploy." }, 503);
          const active = await db.prepare("SELECT id FROM discovery_runs WHERE status IN ('running','importing') AND started_at > ? ORDER BY id DESC LIMIT 1")
            .bind(new Date(Date.now() - STALE_RUN_MS).toISOString()).first();
          if (active) return json({ error: "A discovery run is already in progress.", run: await advanceRun(env, active.id) }, 409);
          return json(await startDiscovery(env, selected), 202);
        }
        if (url.pathname === "/api/jobs" && request.method === "GET") return json(await listJobs(db, url.searchParams));
        if (url.pathname === "/api/jobs/delete" && request.method === "POST") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const body = await request.json().catch(() => ({}));
          if (!Array.isArray(body.job_ids) && (typeof body.filter !== "object" || body.filter === null)) return json({ error: "Select jobs to delete." }, 400);
          return json({ deleted: await deleteJobs(db, body) });
        }
        const jobMatch = url.pathname.match(/^\/api\/jobs\/(\d+)$/);
        if (jobMatch && request.method === "GET") {
          const job = await getJob(db, Number(jobMatch[1]));
          return job ? json(job) : json({ error: "Job not found" }, 404);
        }
        if (url.pathname === "/api/runs" && request.method === "GET") {
          const result = await db.prepare("SELECT * FROM discovery_runs ORDER BY started_at DESC LIMIT 10").all();
          return json(result.results || []);
        }
        const runMatch = url.pathname.match(/^\/api\/runs\/(\d+)$/);
        if (runMatch && request.method === "GET") {
          const run = await advanceRun(env, Number(runMatch[1]));
          return run ? json(run) : json({ error: "Run not found" }, 404);
        }
        return json({ error: "Not found" }, 404);
      }
      return env.ASSETS.fetch(request);
    } catch (error) { console.error(request.method, url.pathname, error.stack || error.message); return json({ error: error.message || "Internal error" }, 500); }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      console.log("scheduled discovery started", new Date().toISOString());
      const preferences = await getPreferences(requireDb(env));
      if (preferences.schedule !== "daily") return;
      const selected = portalOptions(env).filter(p => p.configured).map(p => p.id);
      let run = await startDiscovery(env, selected);
      for (let i = 0; i < 60 && ACTIVE.includes(run?.status); i += 1) { await sleep(10000); run = await advanceRun(env, run.id); }
    })());
  }
};
