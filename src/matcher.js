import { resolveLocations } from "./locations.js";
const normalize = (value = "") => String(value).toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").trim();
const tokens = (value = "") => new Set(normalize(value).split(/\s+/).filter(Boolean));

export function calculateMatch(job, preferences) {
  const required = new Set((job.skills || []).map(normalize).filter(Boolean));
  const preferred = new Set((preferences.skills || []).map(normalize).filter(Boolean));
  const titleWords = tokens(job.title);
  const roleWords = (preferences.job_titles || []).flatMap(x => [...tokens(x)]);
  const titleHits = roleWords.filter(word => titleWords.has(word)).length;
  const roleScore = roleWords.length ? Math.min(1, titleHits / Math.min(roleWords.length, 4)) : 0.5;

  const skillHits = [...preferred].filter(skill => required.has(skill) ||
    normalize(job.description || "").includes(skill)).length;
  const skillScore = preferred.size ? skillHits / preferred.size : 0.5;

  const years = Number(preferences.experience_years || 0);
  const min = Number(job.experience_min ?? 0);
  const max = Number(job.experience_max ?? 99);
  const experienceScore = !years || (years >= min && years <= max) ? 1 :
    years < min ? Math.max(0, 1 - (min - years) / Math.max(min, 1)) :
    Math.max(0, 1 - (years - max) / Math.max(years, 1));

  const locations = resolveLocations(preferences.locations).terms.map(normalize);
  const jobLocation = normalize(job.location || "");
  const remote = /remote|work from home|wfh/i.test(jobLocation + " " + (job.work_mode || ""));
  const locationScore = !locations.length || locations.some(x => jobLocation.includes(x)) ||
    (remote && (preferences.work_modes || []).includes("remote")) ? 1 : 0.35;

  const score = Math.round((skillScore * 50 + roleScore * 20 +
    experienceScore * 20 + locationScore * 10) * 100) / 100;
  return {
    score,
    matched_skills: [...preferred].filter(skill => required.has(skill) ||
      normalize(job.description || "").includes(skill)),
    missing_skills: [...preferred].filter(skill => !(required.has(skill) ||
      normalize(job.description || "").includes(skill))),
    recommendation: score >= Number(preferences.min_match_score || 75) ? "recommended" : "review"
  };
}
