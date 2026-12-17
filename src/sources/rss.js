// Public RSS/Atom and JSON job-board adapters. Always preserve original job URLs and source attribution.
function cleanHtml(input = "") {
  return String(input).replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"').replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ").trim();
}
function tag(xml, name) {
  const match = xml.match(new RegExp("<(?:[\\w.-]+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?" + name + ">", "i"));
  return match ? cleanHtml(match[1]) : "";
}
function toJob(item, source) {
  const tags = [Array.isArray(item.tags) ? item.tags.join(", ") : (item.tags || ""), item.jobIndustry, item.jobType, item.jobLevel].filter(Boolean).join(", ");
  const published = item.published_at || item.publication_date || item.pubDate || item.created_at || item.date || null;
  return {
    title: item.title || item.position || item.jobTitle || "",
    url: item.url || item.link || item.jobUrl || "",
    description: [cleanHtml(item.description || item.jobDescription || item.summary || ""), tags].filter(Boolean).join(" | "),
    published_at: typeof published === "number" ? new Date(published < 1e12 ? published * 1000 : published).toISOString() : published,
    company: item.company || item.company_name || item.companyName || "",
    location: item.location || item.jobGeo || item.jobLocation || item.candidate_required_location || item.candidate_location || "",
    work_mode: item.remote === true ? "remote" : (item.remote ? String(item.remote) : ""),
    source
  };
}
export async function fetchFeed(url) {
  const response = await fetch(url, {
    headers: { "user-agent": "AIJobFinder/0.3 (+job discovery)", "accept": "application/json, application/rss+xml, application/atom+xml, application/xml, text/xml" },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error("Feed returned HTTP " + response.status);
  const body = await response.text();
  if (/^\s*[\[{]/.test(body)) {
    const data = JSON.parse(body);
    const entries = Array.isArray(data) ? data : (data.jobs || data.items || data.data || []);
    return entries.map(item => toJob(item, new URL(url).hostname)).filter(item => item.title && item.url);
  }
  const chunks = body.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  return chunks.map(chunk => {
    const linkTag = chunk.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i);
    const linkText = tag(chunk, "link");
    return toJob({
      title: tag(chunk, "title"),
      url: (linkTag && linkTag[1]) || linkText || tag(chunk, "guid"),
      description: tag(chunk, "description") || tag(chunk, "summary") || tag(chunk, "content"),
      published_at: tag(chunk, "pubDate") || tag(chunk, "published") || tag(chunk, "updated")
    }, new URL(url).hostname);
  }).filter(item => item.title && item.url);
}
