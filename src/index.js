import { createSupabase } from "./supabase.js";
import { calculateMatch } from "./matcher.js";
import { fetchFeed } from "./sources/rss.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const authorized = (request, env) => env.APP_API_KEY && request.headers.get("x-api-key") === env.APP_API_KEY;
function normalizeJob(item) {
  const url = new URL(item.url);
  return {
    title: item.title.slice(0, 300), company: item.company || null,
    location: item.location || null, work_mode: /remote|wfh/i.test(item.location || "") ? "remote" : null,
    description: (item.description || "").slice(0, 12000),
    source_name: item.source, source_url: url.toString(),
    published_at: item.published_at && !Number.isNaN(Date.parse(item.published_at)) ? new Date(item.published_at).toISOString() : null,
    skills: extractSkills(item.title + " " + (item.description || ""))
  };
}
const SKILLS = [".NET","C#","ASP.NET Core","Angular","Node.js","SQL Server","Microservices","Azure","AWS","Docker","Kubernetes","Java","Python","React","JavaScript","TypeScript","REST API","Git"];
function extractSkills(text) {
  const source = text.toLowerCase();
  return SKILLS.filter(skill => source.includes(skill.toLowerCase()));
}
async function discover(env) {
  const db = createSupabase(env);
  const started = new Date().toISOString();
  const feeds = (env.DISCOVERY_FEEDS || "").split(",").map(x => x.trim()).filter(Boolean);
  let raw = [], errors = [];
  for (const feed of feeds.slice(0, 8)) {
    try { raw.push(...await fetchFeed(feed)); }
    catch (error) { errors.push({ feed, error: error.message }); }
  }
  const jobs = raw.map(normalizeJob);
  const unique = [...new Map(jobs.map(job => [job.source_url, job])).values()];
  const saved = await db.saveJobs(unique);
  const preferences = await db.getPreferences();
  const matches = saved.map(job => ({ job_id: job.id, ...calculateMatch(job, preferences), evaluated_at: new Date().toISOString() }));
  if (matches.length) await db.saveMatches(matches);
  const run = { started_at: started, finished_at: new Date().toISOString(), source_count: feeds.length, fetched_count: raw.length, saved_count: saved.length, error_summary: errors };
  await db.recordRun(run);
  return { ...run, matches: matches.length, errors };
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) {
        const db = createSupabase(env);
        if (url.pathname === "/api/health") return json({ ok: true, service: "AIJobFinder" });
        if (url.pathname === "/api/preferences" && request.method === "GET") return json(await db.getPreferences());
        if (url.pathname === "/api/preferences" && request.method === "PUT") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          const data = await request.json();
          const allowed = ["job_titles","skills","locations","work_modes","experience_years","min_match_score","schedule","salary_min","salary_max"];
          const clean = Object.fromEntries(Object.entries(data).filter(([key]) => allowed.includes(key)));
          if (clean.min_match_score !== undefined && (clean.min_match_score < 0 || clean.min_match_score > 100)) return json({ error: "min_match_score must be 0-100" }, 400);
          return json(await db.savePreferences(clean));
        }
        if (url.pathname === "/api/discover" && request.method === "POST") {
          if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
          return json(await discover(env));
        }
        if (url.pathname === "/api/jobs" && request.method === "GET") return json(await db.listJobs(Number(url.searchParams.get("minScore") || 0)));
        if (url.pathname === "/api/runs" && request.method === "GET") return json(await db.listRuns());
        return json({ error: "Not found" }, 404);
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      return json({ error: error.message || "Internal error" }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(discover(env));
  }
};
