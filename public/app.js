let apiKey = "";
let jobs = [];
let total = 0;
let portals = [];
const selected = new Set();
let allMatching = false; // true = everything matching the current filter (all pages) is selected
const PAGE_SIZE = 50;
const PREFS_ONLY_KEY = "aijobfinder-prefs-only";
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
  const badges = [j.work_mode, j.experience_text, j.salary_text && j.salary_text !== "Not disclosed" ? j.salary_text : null]
    .filter(Boolean).map(b => `<span class="badge">${escapeHtml(b)}</span>`).join("");
  const status = j.application_status ? `<span class="badge ${escapeHtml(j.application_status)}">${escapeHtml(j.application_status)}</span>` : "";
  return `<article class="job"><div><label class="job-select"><input type="checkbox" data-select="${j.id}" ${allMatching || selected.has(j.id) ? "checked" : ""}> Select</label>
    <h3><button class="link" data-job="${j.id}">${escapeHtml(j.title)}</button></h3>
    <p>${escapeHtml(j.company || "Company not specified")} · ${escapeHtml(j.location || "Location not specified")}</p>
    <p>${status}${badges}</p>
    <p>${escapeHtml(snippet)}${snippet.length >= 320 ? "…" : ""}</p><p>${matched}</p>
    <p class="source-label">Source: ${escapeHtml(j.source_name || "Job board")}</p>
    <div class="job-actions"><button class="link" data-job="${j.id}">View details</button><a href="${safeUrl(j.apply_url || j.source_url)}" target="_blank" rel="noopener noreferrer">Open &amp; apply on ${escapeHtml(j.source_name || "portal")} ↗</a></div></div>
    <div class="score">${Math.round(j.match?.score ?? 0)}%</div></article>`;
}
function renderJobs() {
  $("jobs").innerHTML = jobs.length ? jobs.map(jobCard).join("") : '<div class="empty-state"><strong>No jobs match this view yet.</strong><p>Try “All jobs”, clear the search, or run Discover now to fetch fresh listings.</p></div>';
  $("resultInfo").textContent = total ? `· showing ${jobs.length} of ${total}` : "";
  $("loadMore").hidden = jobs.length >= total;
  updateSelection();
}
function updateSelection() {
  const n = allMatching ? total : selected.size;
  $("shortlistSelected").textContent = `Add selected to shortlist (${n})`;
  $("shortlistSelected").disabled = !n || allMatching;
  $("deleteSelected").textContent = `Delete selected (${n})`;
  $("deleteSelected").disabled = !n;
  const banner = $("selectBanner");
  if (allMatching) {
    banner.innerHTML = `All ${total} jobs matching this filter are selected (jobs on your shortlist are kept). <button type="button" id="clearAll">Clear selection</button>`;
    banner.hidden = false;
  } else if (jobs.length && jobs.length < total && jobs.every(j => selected.has(j.id))) {
    banner.innerHTML = `${jobs.length} jobs selected. <button type="button" id="pickAll">Select all ${total} matching this filter</button>`;
    banner.hidden = false;
  } else banner.hidden = true;
}
function jobQuery(offset) {
  const p = new URLSearchParams({ limit: PAGE_SIZE, offset, minScore: $("filter").value || 0 });
  if ($("keywordFilter").value.trim()) p.set("q", $("keywordFilter").value.trim());
  if ($("sourceFilter").value) p.set("source", $("sourceFilter").value);
  if ($("prefsOnly").checked) p.set("prefs", "1");
  return "/api/jobs?" + p;
}
let loadToken = 0;
async function loadJobs(append = false) {
  const token = ++loadToken;
  const data = await api(jobQuery(append ? jobs.length : 0));
  if (token !== loadToken) return; // a newer filter change superseded this request
  if (!append) allMatching = false; // a new filter or reload: the old "select all" no longer describes this list
  jobs = append ? jobs.concat(data.jobs) : data.jobs;
  total = data.total;
  $("jobCount").textContent = data.stats.all;
  $("matchCount").textContent = data.stats.recommended;
  $("prefsNote").textContent = data.matching_preferences
    ? `Showing jobs that fit your locations, work modes and experience (${data.total} of ${data.stats.all} stored).`
    : "Showing every stored job, including ones outside your preferences.";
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
    ${j.experience_text || j.salary_text ? `<p class="meta">${[j.experience_text && "Experience: " + escapeHtml(j.experience_text), j.salary_text && "Salary: " + escapeHtml(j.salary_text)].filter(Boolean).join(" · ")}</p>` : ""}
    <div class="dialog-actions"><a class="apply-link" href="${safeUrl(j.apply_url || j.source_url)}" target="_blank" rel="noopener noreferrer">Open and apply on ${escapeHtml(j.source_name)} ↗</a>
    <button class="secondary" type="button" data-set-status="shortlisted" data-id="${j.id}">${j.application_status === "shortlisted" ? "In shortlist" : "Add to shortlist"}</button>
    <button class="secondary" type="button" data-set-status="applied" data-id="${j.id}">${j.application_status === "applied" ? "Applied ✓" : "Mark as applied"}</button></div>`;
  if (!$("jobDialog").open) $("jobDialog").showModal();
}
async function loadRuns() {
  const runs = await api("/api/runs");
  $("lastRun").textContent = runs[0] ? new Date(runs[0].finished_at || runs[0].started_at).toLocaleString() : "Never";
  $("runs").innerHTML = runs.length ? runs.map(r => {
    let errors = []; try { errors = JSON.parse(r.error_summary || "[]"); } catch {}
    return `<div class="run-row"><span>${new Date(r.started_at).toLocaleString()} — ${escapeHtml(r.status)} — fetched ${r.fetched_count}, saved ${r.saved_count}</span>${errors.length ? `<small class="run-error">${errors.map(e => escapeHtml(e.feed + ": " + e.error)).join(" · ")}</small>` : (r.status === "completed" ? "<small class='run-ok'>All sources responded.</small>" : "")}</div>`;
  }).join("") : "No runs yet. Select Discover now to fetch jobs.";
}
async function setStatus(ids, status) {
  const key = await askKey();
  await api("/api/applications", { method: "PUT", headers: { "x-api-key": key }, body: JSON.stringify({ job_ids: ids, status }) });
}
async function loadShortlist() {
  const items = await api("/api/applications");
  const open = items.filter(i => i.status === "shortlisted").length, done = items.filter(i => i.status === "applied").length;
  $("shortlistInfo").textContent = items.length ? `· ${open} to apply, ${done} applied` : "";
  $("openAll").disabled = !open;
  $("shortlist").innerHTML = items.length ? items.map(i => `<div class="shortlist-row"><div><strong>${escapeHtml(i.title)}</strong>
    <small>${escapeHtml(i.company || "Company not specified")} · ${escapeHtml(i.location || "")} · ${Math.round(i.score ?? 0)}% match</small>
    <span class="badge ${escapeHtml(i.status)}">${escapeHtml(i.status)}</span></div>
    <div class="row-actions"><a href="${safeUrl(i.apply_url)}" target="_blank" rel="noopener noreferrer">Open &amp; apply ↗</a>
    ${i.status === "applied" ? "" : `<button class="secondary" type="button" data-app-status="applied" data-id="${i.id}">Mark applied</button>`}
    <button class="secondary" type="button" data-app-remove="${i.id}">Remove</button></div></div>`).join("")
    : '<p class="muted">Nothing shortlisted yet. Tick jobs above and choose “Add selected to shortlist”.</p>';
  window.__shortlist = items;
}
async function refresh() { await Promise.all([loadJobs(), loadRuns(), loadStatus(), loadShortlist()]); }
let debounce;
const reload = () => loadJobs().catch(e => alert(e.message));
$("save").onclick = () => savePreferences().catch(e => alert(e.message));
$("discover").onclick = discover;
$("filter").onchange = reload;
$("sourceFilter").onchange = reload;
$("keywordFilter").oninput = () => { clearTimeout(debounce); debounce = setTimeout(reload, 300); };
$("loadMore").onclick = async () => { $("loadMore").disabled = true; try { await loadJobs(true); } catch (e) { alert(e.message); } finally { $("loadMore").disabled = false; } };
$("jobs").onclick = e => { const b = e.target.closest("[data-job]"); if (b) showJob(b.dataset.job).catch(err => alert(err.message)); };
$("jobs").onchange = e => { const c = e.target.closest("[data-select]"); if (!c) return; if (allMatching) { allMatching = false; selected.clear(); jobs.forEach(j => selected.add(j.id)); } const id = Number(c.dataset.select); c.checked ? selected.add(id) : selected.delete(id); updateSelection(); };
$("selectBanner").onclick = e => {
  if (e.target.id === "pickAll") { allMatching = true; renderJobs(); }
  else if (e.target.id === "clearAll") { allMatching = false; selected.clear(); renderJobs(); }
};
$("deleteSelected").onclick = async () => {
  const n = allMatching ? total : selected.size;
  if (!n) return;
  const ok = confirm(`Delete ${n} job${n > 1 ? "s" : ""}? They will not come back in future searches.` + (allMatching ? "\nJobs on your shortlist are kept." : ""));
  if (!ok) return;
  try {
    const key = await askKey();
    let body;
    if (allMatching) {
      const filter = Object.fromEntries(new URLSearchParams(jobQuery(0).split("?")[1]));
      delete filter.limit; delete filter.offset;
      body = { filter };
    } else body = { job_ids: [...selected] };
    const result = await api("/api/jobs/delete", { method: "POST", headers: { "x-api-key": key }, body: JSON.stringify(body) });
    selected.clear(); allMatching = false;
    await Promise.all([loadJobs(), loadShortlist()]);
    $("runProgress").textContent = `Deleted ${result.deleted} job${result.deleted === 1 ? "" : "s"}.`;
  } catch (e) { if (e.message !== "Cancelled") alert(e.message); }
};
$("selectAll").onclick = () => { allMatching = false; const all = jobs.length && jobs.every(j => selected.has(j.id)); jobs.forEach(j => all ? selected.delete(j.id) : selected.add(j.id)); renderJobs(); };
$("shortlistSelected").onclick = async () => {
  try { await setStatus([...selected], "shortlisted"); selected.clear(); await Promise.all([loadJobs(), loadShortlist()]); }
  catch (e) { if (e.message !== "Cancelled") alert(e.message); }
};
$("prefsOnly").onchange = () => { try { localStorage.setItem(PREFS_ONLY_KEY, $("prefsOnly").checked ? "1" : "0"); } catch {} reload(); };
$("shortlist").onclick = async e => {
  try {
    const mark = e.target.closest("[data-app-status]"), remove = e.target.closest("[data-app-remove]");
    if (mark) { await setStatus([Number(mark.dataset.id)], mark.dataset.appStatus); }
    else if (remove) { const key = await askKey(); await api("/api/applications/" + remove.dataset.appRemove, { method: "DELETE", headers: { "x-api-key": key } }); }
    else return;
    await Promise.all([loadJobs(), loadShortlist()]);
  } catch (err) { if (err.message !== "Cancelled") alert(err.message); }
};
$("openAll").onclick = () => {
  const next = (window.__shortlist || []).filter(i => i.status === "shortlisted").slice(0, 5);
  const blocked = next.filter(i => !window.open(safeUrl(i.apply_url), "_blank", "noopener")).length;
  if (blocked) alert("Your browser blocked " + blocked + " tab(s). Allow pop-ups for this site, or use the Open & apply links below.");
};
$("jobDialog").onclick = async e => {
  const b = e.target.closest("[data-set-status]"); if (!b) return;
  try { await setStatus([Number(b.dataset.id)], b.dataset.setStatus); await Promise.all([loadJobs(), loadShortlist()]); await showJob(b.dataset.id); }
  catch (err) { if (err.message !== "Cancelled") alert(err.message); }
};
$("closeJob").onclick = () => $("jobDialog").close();
$("themeToggle").onclick = () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
try { $("prefsOnly").checked = localStorage.getItem(PREFS_ONLY_KEY) !== "0"; } catch {}
initTheme();
loadPreferences().then(refresh).catch(e => alert("Setup required: " + e.message));
