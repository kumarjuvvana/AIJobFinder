import { calculateMatch } from "./matcher.js";
import { fetchFeed } from "./sources/rss.js";

const DEFAULT_FEEDS = [
  "https://www.arbeitnow.com/api/job-board-api",
  "https://jobicy.com/api/jobs?count=100"
];
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const authorized = (request, env) => Boolean(env.APP_API_KEY) && request.headers.get("x-api-key") === env.APP_API_KEY;
const getFeedSources = env => {
  const configured = (env.DISCOVERY_FEEDS || "").split(",").map(x => x.trim()).filter(Boolean);
  return (configured.length ? configured : DEFAULT_FEEDS).slice(0, 8).map(feed => {
    const host = new URL(feed).hostname.replace(/^www\\./, "");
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
  try { url = new URL(item.url); } catch { return null; }
  if (!["https:", "http:"].includes(url.protocol)) return null;
  const description = (item.description || "").slice(0, 12000);
  const published = item.published_at && !Number.isNaN(Date.parse(item.published_at)) ? new Date(item.published_at).toISOString() : null;
  return {
    title: (item.title || "Untitled job").slice(0, 300), company: item.company || null, location: item.location || null,
    work_mode: item.work_mode || (/remote|wfh/i.test((item.location || "") + " " + description) ? "remote" : null),
    description, source_name: item.source || url.hostname, source_url: url.toString(), published_at: published,
    skills: extractSkills((item.title || "") + " " + description)
  };
}
async function discover(env, selectedSources) {
  const db = requireDb(env), started = new Date().toISOString();
  const catalog = getFeedSources(env);
  const selected = Array.isArray(selectedSources) ? selectedSources : catalog.map(source => source.id);
  const feeds = catalog.filter(source => selected.includes(source.id));
  const raw = [], errors = [];
  const results = await Promise.all(feeds.map(async source => {
    try {
      const parsed = new URL(source.url);
      if (parsed.protocol !== "https:") throw new Error("Only HTTPS feeds are allowed");
      return { feed: source.url, jobs: await fetchFeed(source.url) };
    } catch (error) { return { feed: source.url, error: error.message }; }
  }));
  for (const result of results) {
    if (result.error) errors.push({ feed: result.feed, error: result.error });
    else raw.push(...result.jobs);
  }

  // Bound the work per invocation so public feeds cannot exhaust the Worker request budget.
  const unique = [...new Map(raw.map(normalizeJob).filter(Boolean).map(job => [job.source_url, job])).values()].slice(0, 80);
  const preferences = await getPreferences(db);
  const CHUNK_SIZE = 35;
  let savedCount = 0;

  // Batch D1 writes and ID lookups instead of issuing three D1 calls per listing.
  for (let offset = 0; offset < unique.length; offset += CHUNK_SIZE) {
    const chunk = unique.slice(offset, offset + CHUNK_SIZE);
    const upserts = chunk.map(job => db.prepare(`INSERT INTO jobs
      (title, company, location, work_mode, description, source_name, source_url, published_at, skills, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(source_url) DO UPDATE SET title=excluded.title, company=excluded.company,
      location=excluded.location, work_mode=excluded.work_mode, description=excluded.description,
      published_at=excluded.published_at, skills=excluded.skills`)
      .bind(job.title, job.company, job.location, job.work_mode, job.description, job.source_name,
        job.source_url, job.published_at, JSON.stringify(job.skills)));
    await db.batch(upserts);

    const placeholders = chunk.map(() => "?").join(",");
    const urls = chunk.map(job => job.source_url);
    const found = await db.prepare(`SELECT id, source_url FROM jobs WHERE source_url IN (${placeholders})`).bind(...urls).all();
    const idByUrl = new Map((found.results || []).map(row => [row.source_url, row.id]));
    const matchStatements = [];
    for (const job of chunk) {
      const id = idByUrl.get(job.source_url);
      if (!id) continue;
      const match = calculateMatch(job, preferences);
      matchStatements.push(db.prepare(`INSERT INTO job_matches
        (job_id, score, matched_skills, missing_skills, recommendation, evaluated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(job_id) DO UPDATE SET score=excluded.score,
        matched_skills=excluded.matched_skills, missing_skills=excluded.missing_skills,
        recommendation=excluded.recommendation, evaluated_at=datetime('now')`)
        .bind(id, match.score, JSON.stringify(match.matched_skills),
          JSON.stringify(match.missing_skills), match.recommendation));
    }
    if (matchStatements.length) await db.batch(matchStatements);
    savedCount += matchStatements.length;
  }

  const finished = new Date().toISOString();
  await db.prepare(`INSERT INTO discovery_runs (started_at, finished_at, source_count, fetched_count, saved_count, error_summary)
    VALUES (?, ?, ?, ?, ?, ?)`).bind(started, finished, feeds.length, raw.length, savedCount, JSON.stringify(errors)).run();
  return { started_at: started, finished_at: finished, source_count: feeds.length,
    fetched_count: raw.length, processed_count: unique.length, saved_count: savedCount, matches: savedCount, errors };
}
async function listJobs(db, minScore) {
  const result = await db.prepare(`SELECT j.*, m.score, m.matched_skills, m.missing_skills, m.recommendation
    FROM jobs j LEFT JOIN job_matches m ON m.job_id = j.id
    WHERE COALESCE(m.score, 0) >= ? ORDER BY COALESCE(m.score, 0) DESC, j.published_at DESC LIMIT 150`).bind(minScore).all();
  return (result.results || []).map(row => ({ ...row, skills: JSON.parse(row.skills || "[]"),
    match: row.score === null ? null : { score: row.score, matched_skills: JSON.parse(row.matched_skills || "[]"),
      missing_skills: JSON.parse(row.missing_skills || "[]"), recommendation: row.recommendation } }));
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) {
        const db = requireDb(env);
        if (url.pathname === "/api/health") return json({ ok: true, service: "AIJobFinder", database: "Cloudflare D1" });
        if (url.pathname === "/api/status") {
          const feeds = getFeeds(env).map(feed => { const u = new URL(feed); return { name: u.hostname, host: u.hostname, url: feed }; });
          return json({ app: "AI Job Finder", hosting: { provider: "Cloudflare Workers", connected: true },
            database: { provider: "Cloudflare D1", binding: "DB", connected: Boolean(env.DB) },
            dashboard: { provider: "Cloudflare Worker Static Assets", binding: "ASSETS", connected: Boolean(env.ASSETS) },
            job_sources: getFeedSources(env), source_count: getFeedSources(env).length, source_mode: (env.DISCOVERY_FEEDS || "").trim() ? "Configured feeds" : "Built-in public feeds",
            portal_options: [{ id: "naukri", name: "Naukri", mode: "official-search", fetch_supported: false, url: "https://www.naukri.com/" }] });
        }
        if (url.pathname === "/api/preferences" && request.method === "GET") return json(await getPreferences(db));
        if (url.pathname === "/api/preferences" && request.method === "PUT") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const data = await request.json();
          const allowed = ["job_titles","skills","locations","work_modes","experience_years","min_match_score","schedule","salary_min","salary_max"];
          const clean = Object.fromEntries(Object.entries(data).filter(([key]) => allowed.includes(key)));
          if (clean.min_match_score !== undefined && (Number(clean.min_match_score) < 0 || Number(clean.min_match_score) > 100)) return json({ error: "min_match_score must be 0-100" }, 400);
          if (clean.schedule && !["daily","manual"].includes(clean.schedule)) return json({ error: "schedule must be daily or manual" }, 400);
          return json(await savePreferences(db, clean));
        }
        if (url.pathname === "/api/discover" && request.method === "POST") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const body = await request.json().catch(() => ({}));
          const catalog = getFeedSources(env);
          const selected = Array.isArray(body.selectedSources) ? body.selectedSources : catalog.map(source => source.id);
          const valid = selected.filter(id => catalog.some(source => source.id === id));
          if (!valid.length) return json({ error: "Select at least one supported feed portal. Naukri is currently available as an official search link, not an importable public feed." }, 400);
          return json(await discover(env, valid));
        }
        if (url.pathname === "/api/jobs" && request.method === "GET") return json(await listJobs(db, Number(url.searchParams.get("minScore") || 0)));
        if (url.pathname === "/api/runs" && request.method === "GET") {
          const result = await db.prepare("SELECT * FROM discovery_runs ORDER BY started_at DESC LIMIT 10").all();
          return json(result.results || []);
        }
        return json({ error: "Not found" }, 404);
      }
      return env.ASSETS.fetch(request);
    } catch (error) { return json({ error: error.message || "Internal error" }, 500); }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const preferences = await getPreferences(requireDb(env));
      if (preferences.schedule === "daily") await discover(env);
    })());
  }
};
