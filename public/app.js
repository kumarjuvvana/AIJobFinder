let apiKey = "";
let allJobs = [];
const PORTAL_PREF_KEY = "aijobfinder-selected-portals";
const FEED_PORTALS = ["arbeitnow", "jobicy"];
const $ = id => document.getElementById(id);
async function api(path, options={}) {
  const response = await fetch(path, { ...options, headers: { "content-type":"application/json", ...(options.headers||{}) } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}
function lines(value) { return value.split(",").flatMap(part=>part.split(String.fromCharCode(10))).map(x=>x.trim()).filter(Boolean); }
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $("themeToggle").textContent = theme === "dark" ? "☀️ Light mode" : "🌙 Dark mode";
  $("themeToggle").setAttribute("aria-label", theme === "dark" ? "Switch to light mode" : "Switch to dark mode");
  try { localStorage.setItem("aijobfinder-theme", theme); } catch {}
}
function initTheme() {
  let saved = "light";
  try { saved = localStorage.getItem("aijobfinder-theme") || "light"; } catch {}
  applyTheme(saved === "dark" ? "dark" : "light");
}
function selectedPortals() {
  return ["arbeitnow","jobicy","naukri"].filter(id => $("portal" + id[0].toUpperCase() + id.slice(1)).checked);
}
function loadPortalSelection() {
  let saved = FEED_PORTALS;
  try { const raw = localStorage.getItem(PORTAL_PREF_KEY); if (raw) saved = JSON.parse(raw); } catch {}
  for (const id of ["arbeitnow","jobicy","naukri"]) $("portal" + id[0].toUpperCase() + id.slice(1)).checked = saved.includes(id);
}
function savePortalSelection() {
  try { localStorage.setItem(PORTAL_PREF_KEY, JSON.stringify(selectedPortals())); } catch {}
}
function buildNaukriSearchUrl() {
  const terms = [...lines($("titles").value), ...lines($("skills").value)].slice(0, 8).join(" ");
  const params = new URLSearchParams();
  if (terms) params.set("keyword", terms);
  const location = lines($("locations").value)[0];
  if (location) params.set("location", location);
  const years = $("experience").value;
  if (years) params.set("experience", years);
  return "https://www.naukri.com/jobs?" + params.toString();
}
async function loadStatus() {
  const s = await api("/api/status");
  $("connectionState").textContent = s.database.connected && s.hosting.connected ? "Connected" : "Connection issue";
  $("connectionState").className = "status-pill " + (s.database.connected && s.hosting.connected ? "ok" : "error");
  const rows = [
    ["Hosting", s.hosting.provider, s.hosting.connected, "Application and API"],
    ["Database", s.database.provider + " (" + s.database.binding + ")", s.database.connected, "Preferences, jobs and run history"],
    ["Dashboard assets", s.dashboard.provider, s.dashboard.connected, "HTML, CSS and JavaScript"]
  ];
  $("connections").innerHTML = rows.map(([name,provider,ok,detail]) => `<div class="connection-row"><span class="connection-dot ${ok?"ok":"bad"}"></span><div><strong>${escapeHtml(name)}</strong><small>${escapeHtml(provider)} · ${escapeHtml(detail)}</small></div><b class="connection-result">${ok?"Connected":"Unavailable"}</b></div>`).join("") +
    `<div class="source-list"><strong>Job discovery sources · ${s.source_mode}</strong><div>${s.job_sources.map(x=>`<a href="${safeUrl(x.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(x.name)}</a>`).join("")}</div></div>`;
}
async function loadPreferences() {
  const p = await api("/api/preferences");
  $("titles").value=(p.job_titles||[]).join(", ");
  $("skills").value=(p.skills||[]).join(", ");
  $("locations").value=(p.locations||[]).join(", ");
  $("modes").value=(p.work_modes||[]).join(", ");
  $("experience").value=p.experience_years ?? 18;
  $("threshold").value=p.min_match_score ?? 60;
  $("schedule").value=p.schedule || "manual";
}
async function savePreferences() {
  const key = await askKey();
  await api("/api/preferences",{method:"PUT",headers:{"x-api-key":key},body:JSON.stringify({
    job_titles:lines($("titles").value),skills:lines($("skills").value),
    locations:lines($("locations").value),work_modes:lines($("modes").value),
    experience_years:Number($("experience").value),min_match_score:Number($("threshold").value),
    schedule:$("schedule").value
  })});
  alert("Preferences saved to Cloudflare D1.");
}
async function askKey() {
  if(apiKey) return apiKey;
  $("keyDialog").showModal();
  return new Promise((resolve,reject)=>{
    $("confirmKey").onclick=e=>{e.preventDefault();apiKey=$("apiKey").value;$("keyDialog").close();resolve(apiKey);};
    $("keyDialog").querySelector('button[value="cancel"]').onclick=()=>reject(new Error("Cancelled"));
  });
}
async function discover() {
  try {
    const portals = selectedPortals();
    const feedSources = portals.filter(id => FEED_PORTALS.includes(id));
    if (portals.includes("naukri")) {
      $("portalNotice").textContent = "Naukri opens in a new tab using your saved search preferences. Importing Naukri results is not enabled because no official public job-search API is available.";
    }
    if (!feedSources.length) {
      if (portals.includes("naukri")) { window.open(buildNaukriSearchUrl(), "_blank", "noopener,noreferrer"); return; }
      throw new Error("Select at least one supported job feed.");
    }
    const key=await askKey(); $("discover").disabled=true; $("discover").textContent="Discovering…";
    const result=await api("/api/discover",{method:"POST",headers:{"x-api-key":key},body:JSON.stringify({selectedSources:feedSources})});
    if (portals.includes("naukri")) window.open(buildNaukriSearchUrl(), "_blank", "noopener,noreferrer");
    const failed=(result.errors||[]).length;
    alert(`Discovery finished. Sources: ${result.source_count}; fetched: ${result.fetched_count}; saved/updated: ${result.saved_count}.${failed?" Failed sources: "+failed+". Check Recent discovery runs for details.":""}`);
    await refresh();
  } catch(e) { alert(e.message); }
  finally { $("discover").disabled=false; $("discover").textContent="Discover now"; }
}
function renderJobs() {
  const min=Number($("filter").value||0), query=$("keywordFilter").value.trim().toLowerCase();
  const jobs=allJobs.filter(j=>(j.match?.score??0)>=min && (!query || [j.title,j.company,j.location,j.description,(j.skills||[]).join(" ")].join(" ").toLowerCase().includes(query)));
  $("jobCount").textContent=allJobs.length;
  $("matchCount").textContent=allJobs.filter(j=>j.match?.recommendation==="recommended").length;
  $("jobs").innerHTML=jobs.length?jobs.map(j=>`<article class="job"><div><h3>${escapeHtml(j.title)}</h3><p>${escapeHtml(j.company||"Company not specified")} · ${escapeHtml(j.location||"Location not specified")}</p><p>${escapeHtml((j.description||"").slice(0,260))}${(j.description||"").length>260?"…":""}</p><p>${(j.match?.matched_skills||[]).map(s=>`<span class="pill">${escapeHtml(s)}</span>`).join(" ")}</p><p class="source-label">Source: ${escapeHtml(j.source_name||"Job board")}</p><a href="${safeUrl(j.source_url)}" target="_blank" rel="noopener noreferrer">View original job ↗</a></div><div class="score">${Math.round(j.match?.score??0)}%</div></article>`).join(""):'<div class="empty-state"><strong>No jobs match this view yet.</strong><p>Try “All jobs”, clear the keyword search, or run Discover now to fetch fresh listings from the connected sources.</p></div>';
}
async function loadJobs() { allJobs=await api("/api/jobs?minScore=0"); renderJobs(); }
async function loadRuns() {
  const runs=await api("/api/runs");
  $("lastRun").textContent=runs[0]?new Date(runs[0].finished_at||runs[0].started_at).toLocaleString():"Never";
  $("runs").innerHTML=runs.length?runs.map(r=>{
    let errors=[]; try { errors=JSON.parse(r.error_summary||"[]"); } catch {}
    return `<div class="run-row"><span>${new Date(r.started_at).toLocaleString()} — fetched ${r.fetched_count}, saved ${r.saved_count}</span>${errors.length?`<small class="run-error">${errors.map(e=>escapeHtml(e.feed+": "+e.error)).join(" · ")}</small>`:"<small class='run-ok'>All configured sources responded.</small>"}</div>`;
  }).join(""):"No runs yet. Select Discover now to fetch jobs.";
}
function escapeHtml(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function safeUrl(v){try{const u=new URL(v);return ["https:","http:"].includes(u.protocol)?u.href:"#";}catch{return "#";}}
async function refresh(){await Promise.all([loadJobs(),loadRuns(),loadStatus()]);}
$("save").onclick=()=>savePreferences().catch(e=>alert(e.message));
for (const id of ["portalArbeitnow","portalJobicy","portalNaukri"]) $(id).onchange=savePortalSelection;
$("searchNaukri").onclick=()=>window.open(buildNaukriSearchUrl(), "_blank", "noopener,noreferrer");
$("discover").onclick=discover;
$("filter").onchange=renderJobs;
$("keywordFilter").oninput=renderJobs;
$("themeToggle").onclick=()=>applyTheme(document.documentElement.dataset.theme==="dark"?"light":"dark");
initTheme();
loadPortalSelection();
loadPreferences().then(refresh).catch(e=>alert("Setup required: "+e.message));
