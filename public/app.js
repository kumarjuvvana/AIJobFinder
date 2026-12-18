let apiKey = "";
let jobs = [];
let total = 0;
let portals = [];
const PAGE_SIZE = 50;
const PORTAL_PREF_KEY = "aijobfinder-selected-portals";
const $ = id => document.getElementById(id);
async function api(path, options={}) {
  const response = await fetch(path, { ...options, headers: { "content-type":"application/json", ...(options.headers||{}) } });
  const data = await response.json();
  if (!response.ok) { const err = new Error(data.error || response.statusText); err.data = data; throw err; }
  return data;
}
function lines(value) { return value.split(",").flatMap(part=>part.split(String.fromCharCode(10))).map(x=>x.trim()).filter(Boolean); }
function escapeHtml(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function safeUrl(v){try{const u=new URL(v);return ["https:","http:"].includes(u.protocol)?u.href:"#";}catch{return "#";}}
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
function selectedPortals() { return [...document.querySelectorAll("#portalOptions input:checked")].map(x => x.value); }
function savePortalSelection() { try { localStorage.setItem(PORTAL_PREF_KEY, JSON.stringify(selectedPortals())); } catch {} }
function renderPortals() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PORTAL_PREF_KEY) || "null"); } catch {}
  $("portalOptions").innerHTML = portals.map(p => {
    const checked = saved ? saved.includes(p.id) : true;
    const note = p.id === "naukri" ? (p.configured ? "Apify API · connected" : "Apify API · add provider key") : p.mode;
    return `<label class="portal-option"><input type="checkbox" value="${escapeHtml(p.id)}" ${checked ? "checked" : ""}><span><strong>${escapeHtml(p.name)}</strong><small>${escapeHtml(note)}</small></span></label>`;
  }).join("") || '<p class="muted">No portals configured.</p>';
  document.querySelectorAll("#portalOptions input").forEach(x => x.onchange = savePortalSelection);
}
async function loadStatus() {
  const s = await api("/api/status");
  portals = s.portal_options || [];
  if (!document.querySelector("#portalOptions input")) renderPortals();
  $("connectionState").textContent = s.database.connected && s.hosting.connected ? "Connected" : "Connection issue";
  $("connectionState").className = "status-pill " + (s.database.connected && s.hosting.connected ? "ok" : "error");
  const rows = [
    ["Hosting", s.hosting.provider, s.hosting.connected, "Application and API"],
    ["Database", s.database.provider + " (" + s.database.binding + ")", s.database.connected, "Preferences, jobs and run history"],
    ["Dashboard assets", s.dashboard.provider, s.dashboard.connected, "HTML, CSS and JavaScript"]
  ];
  $("connections").innerHTML = rows.map(([name,provider,ok,detail]) => `<div class="connection-row"><span class="connection-dot ${ok?"ok":"bad"}"></span><div><strong>${escapeHtml(name)}</strong><small>${escapeHtml(provider)} · ${escapeHtml(detail)}</small></div><b class="connection-result">${ok?"Connected":"Unavailable"}</b></div>`).join("") +
    `<div class="source-list"><strong>Job portals</strong><div>${portals.map(p=>`<span class="pill">${escapeHtml(p.name)}${p.configured?"":" (setup needed)"}</span>`).join("")}</div></div>`;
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
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitForRun(run) {
  const started = Date.now();
  while (["running","importing"].includes(run.status)) {
    $("runProgress").textContent = "Fetching jobs from the selected portals… " + Math.round((Date.now() - started) / 1000) + "s. You can keep browsing; the list refreshes when it finishes.";
    if (Date.now() - started > 15 * 60 * 1000) throw new Error("Discovery is taking too long. Check Recent discovery runs later.");
    await sleep(6000);
    run = await api("/api/runs/" + run.id);
  }
  return run;
}
async function discover() {
  const button = $("discover");
  try {
    const portalIds = selectedPortals();
    if (!portalIds.length) throw new Error("Select at least one job portal.");
    button.disabled = true; button.textContent = "Discovering…";
    const key = await askKey();
    let run;
    try { run = await api("/api/discover", { method:"POST", headers:{"x-api-key":key}, body:JSON.stringify({ selectedSources: portalIds }) }); }
    catch (e) { if (e.data?.run) run = e.data.run; else throw e; } // a run is already in progress: follow it
    run = await waitForRun(run);
    const failed = JSON.parse(run.error_summary || "[]").length;
    $("runProgress").textContent = `Discovery ${run.status}. Fetched ${run.fetched_count}, saved or updated ${run.saved_count}.` + (failed ? ` ${failed} source problem(s): see Recent discovery runs.` : "");
    await refresh();
  } catch(e) { $("runProgress").textContent = e.message; alert(e.message); }
  finally { button.disabled = false; button.textContent = "Discover now"; }
}
function jobCard(j) {
  const matched = (j.match?.matched_skills || []).map(s => `<span class="pill">${escapeHtml(s)}</span>`).join(" ");
  const snippet = (j.snippet || "");
  return `<article class="job"><div><h3><button class="link" data-job="${j.id}">${escapeHtml(j.title)}</button></h3>
    <p>${escapeHtml(j.company || "Company not specified")} · ${escapeHtml(j.location || "Location not specified")}</p>
    <p>${escapeHtml(snippet)}${snippet.length >= 320 ? "…" : ""}</p><p>${matched}</p>
    <p class="source-label">Source: ${escapeHtml(j.source_name || "Job board")}</p>
    <div class="job-actions"><button class="link" data-job="${j.id}">View details</button><a href="${safeUrl(j.source_url)}" target="_blank" rel="noopener noreferrer">Open on ${escapeHtml(j.source_name || "portal")} ↗</a></div></div>
    <div class="score">${Math.round(j.match?.score ?? 0)}%</div></article>`;
}
function renderJobs() {
  $("jobs").innerHTML = jobs.length ? jobs.map(jobCard).join("") : '<div class="empty-state"><strong>No jobs match this view yet.</strong><p>Try “All jobs”, clear the search, or run Discover now to fetch fresh listings.</p></div>';
  $("resultInfo").textContent = total ? `· showing ${jobs.length} of ${total}` : "";
  $("loadMore").hidden = jobs.length >= total;
}
function jobQuery(offset) {
  const p = new URLSearchParams({ limit: PAGE_SIZE, offset, minScore: $("filter").value || 0 });
  if ($("keywordFilter").value.trim()) p.set("q", $("keywordFilter").value.trim());
  if ($("sourceFilter").value) p.set("source", $("sourceFilter").value);
  return "/api/jobs?" + p;
}
let loadToken = 0;
async function loadJobs(append = false) {
  const token = ++loadToken;
  const data = await api(jobQuery(append ? jobs.length : 0));
  if (token !== loadToken) return; // a newer filter change superseded this request
  jobs = append ? jobs.concat(data.jobs) : data.jobs;
  total = data.total;
  $("jobCount").textContent = data.stats.all;
  $("matchCount").textContent = data.stats.recommended;
  const current = $("sourceFilter").value;
  $("sourceFilter").innerHTML = '<option value="">All portals</option>' + data.stats.sources.map(s => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${s.count})</option>`).join("");
  $("sourceFilter").value = current;
  renderJobs();
}
async function showJob(id) {
  const j = await api("/api/jobs/" + id);
  const pills = (list, cls = "") => list.length ? list.map(s => `<span class="pill ${cls}">${escapeHtml(s)}</span>`).join(" ") : '<span class="muted">None</span>';
  $("jobDetail").innerHTML = `<h3>${escapeHtml(j.title)}</h3>
    <p class="meta">${escapeHtml(j.company || "Company not specified")} · ${escapeHtml(j.location || "Location not specified")}${j.work_mode ? " · " + escapeHtml(j.work_mode) : ""}<br>Source: ${escapeHtml(j.source_name)}${j.published_at ? " · Posted " + new Date(j.published_at).toLocaleDateString() : ""}</p>
    <p><strong class="score">${Math.round(j.match?.score ?? 0)}% match</strong> · ${escapeHtml(j.match?.recommendation || "not scored")}</p>
    <h4>Matched skills</h4><p>${pills(j.match?.matched_skills || [])}</p>
    <h4>Skills not found in this listing</h4><p>${pills(j.match?.missing_skills || [], "missing")}</p>
    <h4>Skills detected in the listing</h4><p>${pills(j.skills || [])}</p>
    <h4>Description</h4><div class="desc">${escapeHtml(j.description || "No description available.")}</div>
    <a class="apply-link" href="${safeUrl(j.source_url)}" target="_blank" rel="noopener noreferrer">Open and apply on ${escapeHtml(j.source_name)} ↗</a>`;
  $("jobDialog").showModal();
}
async function loadRuns() {
  const runs = await api("/api/runs");
  $("lastRun").textContent = runs[0] ? new Date(runs[0].finished_at || runs[0].started_at).toLocaleString() : "Never";
  $("runs").innerHTML = runs.length ? runs.map(r => {
    let errors = []; try { errors = JSON.parse(r.error_summary || "[]"); } catch {}
    return `<div class="run-row"><span>${new Date(r.started_at).toLocaleString()} — ${escapeHtml(r.status)} — fetched ${r.fetched_count}, saved ${r.saved_count}</span>${errors.length ? `<small class="run-error">${errors.map(e => escapeHtml(e.feed + ": " + e.error)).join(" · ")}</small>` : (r.status === "completed" ? "<small class='run-ok'>All sources responded.</small>" : "")}</div>`;
  }).join("") : "No runs yet. Select Discover now to fetch jobs.";
}
async function refresh() { await Promise.all([loadJobs(), loadRuns(), loadStatus()]); }
let debounce;
const reload = () => loadJobs().catch(e => alert(e.message));
$("save").onclick = () => savePreferences().catch(e => alert(e.message));
$("discover").onclick = discover;
$("filter").onchange = reload;
$("sourceFilter").onchange = reload;
$("keywordFilter").oninput = () => { clearTimeout(debounce); debounce = setTimeout(reload, 300); };
$("loadMore").onclick = async () => { $("loadMore").disabled = true; try { await loadJobs(true); } catch (e) { alert(e.message); } finally { $("loadMore").disabled = false; } };
$("jobs").onclick = e => { const b = e.target.closest("[data-job]"); if (b) showJob(b.dataset.job).catch(err => alert(err.message)); };
$("closeJob").onclick = () => $("jobDialog").close();
$("themeToggle").onclick = () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
initTheme();
loadPreferences().then(refresh).catch(e => alert("Setup required: " + e.message));
