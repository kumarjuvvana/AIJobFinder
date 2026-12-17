let apiKey = "";
const $ = id => document.getElementById(id);
async function api(path, options={}) {
  const response = await fetch(path, { ...options, headers: { "content-type":"application/json", ...(options.headers||{}) } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || response.statusText);
  return data;
}
function lines(value) { return value.split(/[,\n]/).map(x=>x.trim()).filter(Boolean); }
async function loadPreferences() {
  const p = await api("/api/preferences");
  $("titles").value=(p.job_titles||[]).join(", ");
  $("skills").value=(p.skills||[]).join(", ");
  $("locations").value=(p.locations||[]).join(", ");
  $("modes").value=(p.work_modes||[]).join(", ");
  $("experience").value=p.experience_years ?? 18;
  $("threshold").value=p.min_match_score ?? 75;
  $("schedule").value=p.schedule || "daily";
}
async function savePreferences() {
  const key = await askKey();
  await api("/api/preferences",{method:"PUT",headers:{"x-api-key":key},body:JSON.stringify({
    job_titles:lines($("titles").value),skills:lines($("skills").value),
    locations:lines($("locations").value),work_modes:lines($("modes").value),
    experience_years:Number($("experience").value),min_match_score:Number($("threshold").value),
    schedule:$("schedule").value
  })});
  alert("Preferences saved.");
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
  try { const key=await askKey(); $("discover").disabled=true; $("discover").textContent="Discovering…";
    const result=await api("/api/discover",{method:"POST",headers:{"x-api-key":key}});
    alert(`Discovery complete. Fetched: ${result.fetched_count}, saved: ${result.saved_count}, matches: ${result.matches}`);
    await refresh();
  } catch(e) { alert(e.message); }
  finally { $("discover").disabled=false; $("discover").textContent="Discover now"; }
}
async function loadJobs() {
  const jobs=await api("/api/jobs?minScore="+$("filter").value);
  $("jobCount").textContent=jobs.length;
  $("matchCount").textContent=jobs.filter(j=>j.match?.recommendation==="recommended").length;
  $("jobs").innerHTML=jobs.length?jobs.map(j=>`<article class="job"><div><h3>${escapeHtml(j.title)}</h3><p>${escapeHtml(j.company||"Company not specified")} · ${escapeHtml(j.location||"Location not specified")}</p><p>${escapeHtml((j.description||"").slice(0,260))}</p><p>${(j.match?.matched_skills||[]).map(s=>`<span class="pill">${escapeHtml(s)}</span>`).join(" ")}</p><a href="${safeUrl(j.source_url)}" target="_blank" rel="noopener noreferrer">View original job ↗</a></div><div class="score">${j.match?.score??0}%</div></article>`).join(""):'<p class="muted">No matching jobs yet. Configure a permitted feed and run discovery.</p>';
}
async function loadRuns() {
  const runs=await api("/api/runs");
  $("lastRun").textContent=runs[0]?new Date(runs[0].finished_at||runs[0].started_at).toLocaleString():"Never";
  $("runs").innerHTML=runs.length?runs.map(r=>`<p>${new Date(r.started_at).toLocaleString()} — fetched ${r.fetched_count}, saved ${r.saved_count}</p>`).join(""):"No runs yet.";
}
function escapeHtml(v){return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function safeUrl(v){try{const u=new URL(v);return ["https:","http:"].includes(u.protocol)?u.href:"#";}catch{return "#";}}
async function refresh(){await Promise.all([loadJobs(),loadRuns()]);}
$("save").onclick=()=>savePreferences().catch(e=>alert(e.message));
$("discover").onclick=discover;
$("filter").onchange=loadJobs;
loadPreferences().then(refresh).catch(e=>alert("Setup required: "+e.message));
