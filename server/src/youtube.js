// Finding YouTube videos. Pasted links always work. Searching needs a free key from Google (YOUTUBE_API_KEY),
// and Google allows 100 searches a day, so answers are remembered and nothing is searched while typing.
const KEY = () => process.env.YOUTUBE_API_KEY || "", ID = /^[\w-]{11}$/;
const fail = (m, status = 400) => Object.assign(new Error(m), { soft: true, status });
function idOf(x) {
  const t = String(x || "").trim(); if (ID.test(t)) return t; let u; try { u = new URL(/^https?:/i.test(t) ? t : "https://" + t); } catch { return null; }
  const h = u.hostname.replace(/^(www|m|music)\./, ""), p = u.pathname.split("/").filter(Boolean); let v = null;
  if (h === "youtu.be") v = p[0]; else if (h === "youtube.com" || h === "youtube-nocookie.com") v = u.searchParams.get("v") || (["shorts", "live", "embed"].includes(p[0]) ? p[1] : null);
  return ID.test(v || "") ? v : null;
}
const seconds = s => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || ""); return m ? (m[1] || 0) * 86400 + (m[2] || 0) * 3600 + (m[3] || 0) * 60 + Number(m[4] || 0) : 0; };
const plain = s => String(s || "").replace(/&(amp|lt|gt|quot|#39);/g, (_, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[k]);
async function api(path, q) {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(q)}`, { headers: { "x-goog-api-key": KEY() }, signal: AbortSignal.timeout(8000) }).catch(() => { throw fail("YouTube didn't answer. Try again.", 502); });
  const d = await r.json().catch(() => ({})); if (r.ok) return d; const why = d.error?.errors?.[0]?.reason || d.error?.status || r.status; console.error("[youtube]", path, why);
  throw fail(/quota|rateLimit|RESOURCE_EXHAUSTED/i.test(String(why)) || r.status === 429 ? "That's all the YouTube searches for today. Paste a link instead." : "YouTube search isn't working right now. Paste a link instead.", 502);
}
const shape = v => ({ video: v.id, title: plain(v.snippet.title), sub: plain(v.snippet.channelTitle), thumb: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, duration: seconds(v.contentDetails?.duration) });
const kept = new Map();
async function keep(k, ms, fn) { const h = kept.get(k); if (h && h.until > Date.now()) return h.value; const value = await fn(); kept.delete(k); kept.set(k, { value, until: Date.now() + ms }); if (kept.size > 500) kept.delete(kept.keys().next().value); return value; }
async function search(q, kind) {
  if (!KEY()) return { ready: false, items: [] }; const music = kind === "music", t = String(q || "").trim().toLowerCase().slice(0, 100);
  if (!t) return { ready: true, items: await keep("top:" + kind, 6 * 3600e3, async () => (await api("videos", { part: "snippet,contentDetails,status", chart: "mostPopular", regionCode: "IN", maxResults: 25, ...(music ? { videoCategoryId: "10" } : {}) })).items.filter(v => v.status?.embeddable !== false).map(shape)) };
  return { ready: true, items: await keep(`q:${kind}:${t}`, 24 * 3600e3, async () => {
    const f = await api("search", { part: "id", type: "video", videoEmbeddable: "true", regionCode: "IN", maxResults: 25, q: t, ...(music ? { videoCategoryId: "10" } : {}) }), ids = f.items.map(x => x.id?.videoId).filter(Boolean); if (!ids.length) return [];
    const d = await api("videos", { part: "snippet,contentDetails", id: ids.join(",") }), by = new Map(d.items.map(v => [v.id, shape(v)])); return ids.map(i => by.get(i)).filter(Boolean);
  }) };
}
// Title and channel of a pasted link. This needs no key.
async function info(id) {
  for (const h of kept.values()) { const x = Array.isArray(h.value) && h.value.find(v => v.video === id); if (x) return x; }
  const r = await module.exports._fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent("https://www.youtube.com/watch?v=" + id)}`).catch(() => null);
  if (!r || r.status >= 500 || r.status === 429) return { title: "YouTube video", sub: "YouTube" }; if (r.status === 401 || r.status === 403) throw fail("The owner doesn't allow this video outside YouTube. Try another one."); if (!r.ok) throw fail("That video doesn't exist or is private.");
  const d = await r.json().catch(() => ({})); return { title: String(d.title || "YouTube video").slice(0, 200), sub: String(d.author_name || "YouTube").slice(0, 100) };
}
module.exports = { idOf, search, info, ready: () => Boolean(KEY()), _fetch: u => fetch(u, { signal: AbortSignal.timeout(6000) }) };
