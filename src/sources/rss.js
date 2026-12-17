// Generic RSS/Atom + simple JSON feed adapter. Use only feeds that permit automated access.
function cleanHtml(input = "") {
  return String(input).replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}
function tag(xml, name) {
  const match = xml.match(new RegExp("<(?:[\\w.-]+:)?"+name+"(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?"+name+">", "i"));
  return match ? cleanHtml(match[1]) : "";
}
export async function fetchFeed(url) {
  const response = await fetch(url, { headers: { "user-agent": "AIJobFinder/0.1 (+job discovery)" } });
  if (!response.ok) throw new Error("Feed returned HTTP " + response.status);
  const body = await response.text();
  if (/^\s*\{/.test(body) || /^\s*\[/.test(body)) {
    const data = JSON.parse(body);
    const entries = Array.isArray(data) ? data : (data.jobs || data.items || []);
    return entries.map(item => ({
      title: item.title || item.jobTitle || "",
      url: item.url || item.link || item.jobUrl || "",
      description: cleanHtml(item.description || item.summary || ""),
      published_at: item.published_at || item.date || item.pubDate || null,
      company: item.company || "",
      location: item.location || "",
      source: new URL(url).hostname
    })).filter(item => item.title && item.url);
  }
  const chunks = body.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  return chunks.map(chunk => {
    const linkTag = chunk.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?\s*>/i);
    const linkText = tag(chunk, "link");
    return {
      title: tag(chunk, "title"),
      url: (linkTag && linkTag[1]) || linkText || tag(chunk, "guid"),
      description: tag(chunk, "description") || tag(chunk, "summary") || tag(chunk, "content"),
      published_at: tag(chunk, "pubDate") || tag(chunk, "published") || tag(chunk, "updated") || null,
      company: "",
      location: "",
      source: new URL(url).hostname
    };
  }).filter(item => item.title && item.url);
}
