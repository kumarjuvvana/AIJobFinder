// Naukri has no public search API, so listings come from an Apify Actor (public listings only).
const ACTOR = "data-for-agents~naukri-jobs-scraper";
const DEFAULT_API = "https://api.apify.com/v2";
export const TERMINAL_STATUSES = ["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"];

const headers = env => ({ authorization: "Bearer " + env.APIFY_API_TOKEN, "content-type": "application/json", accept: "application/json" });

async function apify(env, path, init = {}) {
  if (!env.APIFY_API_TOKEN) throw new Error("Naukri integration is not configured. Add APIFY_API_TOKEN as a GitHub Actions secret and redeploy.");
  const response = await fetch((env.APIFY_API_BASE || DEFAULT_API) + path, { ...init, headers: headers(env), signal: AbortSignal.timeout(25000) });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error("Apify Naukri provider returned HTTP " + response.status + (detail ? ": " + detail : ""));
  }
  return response.json();
}

export function buildNaukriInput(env, preferences) {
  const titles = (preferences.job_titles || []).map(x => String(x).trim()).filter(Boolean);
  const skills = (preferences.skills || []).map(x => String(x).trim()).filter(Boolean);
  const keywords = [...new Set([...titles, ...skills])].slice(0, 6);
  if (!keywords.length) throw new Error("Add at least one job title or keyword in Search preferences.");
  // maxJobs is shared by all searches in one run (0 = unlimited). Default gives each keyword a useful share.
  const maxJobs = env.NAUKRI_MAX_JOBS !== undefined && env.NAUKRI_MAX_JOBS !== "" ? Number(env.NAUKRI_MAX_JOBS) : 200;
  return {
    keywords,
    locations: (preferences.locations || []).slice(0, 5),
    experienceYears: Math.max(0, Math.min(30, Math.round(Number(preferences.experience_years || 0)))),
    postedWithin: "7d", jobType: "fulltime", workMode: "any", sortBy: "date",
    maxJobs: Number.isFinite(maxJobs) && maxJobs >= 0 ? Math.floor(maxJobs) : 200,
    onlyNewJobs: false, includeDescriptions: true
  };
}

export async function startNaukriRun(env, preferences) {
  const data = await apify(env, `/acts/${ACTOR}/runs`, { method: "POST", body: JSON.stringify(buildNaukriInput(env, preferences)) });
  if (!data?.data?.id) throw new Error("Apify Naukri provider did not return a run id.");
  return { runId: data.data.id, datasetId: data.data.defaultDatasetId || null };
}

export async function getNaukriRun(env, runId) {
  const data = await apify(env, `/actor-runs/${encodeURIComponent(runId)}`);
  return { status: data?.data?.status || "UNKNOWN", datasetId: data?.data?.defaultDatasetId || null };
}

export async function getNaukriItems(env, datasetId) {
  if (!datasetId) throw new Error("Apify Naukri provider returned no dataset.");
  const data = await apify(env, `/datasets/${encodeURIComponent(datasetId)}/items?clean=true&format=json&limit=1000`);
  if (!Array.isArray(data)) throw new Error("Apify Naukri provider returned an unexpected response.");
  const errors = data.filter(item => item.status === "error").map(item => item.error || item.error_code || "Search returned an error");
  const jobs = data.filter(item => item.status !== "error" && (item.title || item.job_title) && (item.job_url || item.url || item.apply_url))
    .map(item => ({ ...item, title: item.title || item.job_title, url: item.job_url || item.url || item.apply_url,
      source: "Naukri", location: item.location || (item.locations || []).join(", "),
      work_mode: item.work_mode || (item.is_remote ? "remote" : null), published_at: item.posted_at || item.posted_date || null }));
  return { jobs, errors };
}
