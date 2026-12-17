export function createSupabase(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase secrets are not configured");
  const base = env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1";
  async function request(table, { method = "GET", query = "", body } = {}) {
    const response = await fetch(base + "/" + table + (query ? "?" + query : ""), {
      method,
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
        "content-type": "application/json",
        prefer: method === "POST" ? "resolution=merge-duplicates,return=representation" : "return=representation"
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (!response.ok) throw new Error("Supabase " + table + " failed: " + response.status + " " + (await response.text()).slice(0, 500));
    return response.status === 204 ? null : response.json();
  }
  return {
    async getPreferences() {
      const rows = await request("job_preferences", { query: "select=*&limit=1" });
      return rows[0] || defaultPreferences;
    },
    async savePreferences(data) {
      const rows = await request("job_preferences", { method: "POST", query: "on_conflict=id", body: [{ id: 1, ...data, updated_at: new Date().toISOString() }] });
      return rows[0];
    },
    async saveJobs(items) {
      if (!items.length) return [];
      return request("jobs", { method: "POST", query: "on_conflict=source_url", body: items });
    },
    async saveMatches(items) {
      if (!items.length) return [];
      return request("job_matches", { method: "POST", query: "on_conflict=job_id", body: items });
    },
    async listJobs(minScore = 0) {
      const matches = await request("job_matches", { query: "select=job_id,score,matched_skills,missing_skills,recommendation&score=gte." + encodeURIComponent(minScore) + "&order=score.desc&limit=150" });
      if (!matches.length) return [];
      const ids = matches.map(x => x.job_id).join(",");
      const jobs = await request("jobs", { query: "select=*&id=in.(" + ids + ")&order=published_at.desc.nullslast" });
      const map = new Map(matches.map(x => [x.job_id, x]));
      return jobs.map(job => ({ ...job, match: map.get(job.id) }));
    },
    async recordRun(run) {
      return request("discovery_runs", { method: "POST", body: [run] });
    },
    async listRuns() {
      return request("discovery_runs", { query: "select=*&order=started_at.desc&limit=10" });
    }
  };
}
const defaultPreferences = {
  id: 1, job_titles: ["Senior .NET Developer", "Full Stack Developer", "Technical Lead"],
  skills: [".NET", "C#", "ASP.NET Core", "Angular", "Node.js", "SQL Server", "Microservices"],
  locations: ["Hyderabad", "Vijayawada", "Bengaluru", "Chennai"], work_modes: ["remote", "hybrid", "onsite"],
  experience_years: 18, min_match_score: 75, schedule: "daily", salary_min: null, salary_max: null
};
