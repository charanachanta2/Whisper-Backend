// Music catalogue: Apple's 30-second previews, plus Jamendo's full-length free songs if JAMENDO_CLIENT_ID is set.
// Only metadata + the stream URL are stored on posts/stories; audio is streamed from Jamendo.
const GENRES = ["Telugu", "Hindi", "Tamil", "Malayalam", "Kannada", "Punjabi", "English", "Pop", "Hip-Hop/Rap", "R&B/Soul", "Rock", "Electronic", "Lo-Fi", "Devotional", "K-Pop", "Ambient", "Acoustic"];

const cache = new Map(); // key -> { at, value }
// Serves from memory, and keeps serving the last good answer if the music service is down or says "too many".
function cached(key, ttlMs, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.value);
  return loader().then(value => { if (!value.length && hit) return hit.value; cache.delete(key); cache.set(key, { at: Date.now(), value }); if (cache.size > 400) cache.delete(cache.keys().next().value); return value; }, e => { if (hit) return hit.value; throw e; });
}

// --- Apple: 30-second previews of nearly every released song. India's store first, then the US store for what India doesn't have.
const COUNTRY = process.env.MUSIC_COUNTRY || "in", HOUR = 3600e3;
async function apple(url) { const r = await fetch("https://itunes.apple.com" + url, { signal: AbortSignal.timeout(9000) }); if (!r.ok) throw new Error(`iTunes ${r.status}`); return r.json(); }
const itunesSearch = async (term, limit, country = COUNTRY) => ((await apple(`/search?media=music&entity=song&limit=${limit}&country=${country}&term=${encodeURIComponent(term)}`)).results || []).map(fromItunes).filter(Boolean);
// The same song is often on several albums: keep the first.
function unique(lists, limit) { const ids = new Set(), names = new Set(), out = []; for (const t of lists.flat()) { const n = `${t.title}|${t.artist}`.toLowerCase().replace(/[([].*?[)\]]/g, "").replace(/[^\p{L}\p{N}|]/gu, ""); if (ids.has(t.trackId) || names.has(n)) continue; ids.add(t.trackId); names.add(n); out.push(t); } return out.slice(0, limit); }
// Several lists mixed evenly, so the first one doesn't take the whole screen.
const mix = lists => { const out = []; for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]); return out; };
async function several(jobs) { const r = await Promise.allSettled(jobs), ok = r.filter(x => x.status === "fulfilled").map(x => x.value); if (!ok.length) throw r[0].reason; return ok; }
// The songs people are buying and playing most in India today.
async function topSongs() {
  const entries = (await apple(`/${COUNTRY}/rss/topsongs/limit=100/json`)).feed?.entry || [];
  return [].concat(entries).map(e => { const a = [].concat(e.link || []).find(l => l.attributes?.["im:assetType"] === "preview"), art = [].concat(e["im:image"] || []).at(-1)?.label; return a && { trackId: String(e.id?.attributes?.["im:id"] || a.attributes.href), source: "itunes", title: e["im:name"]?.label || "Unknown song", artist: e["im:artist"]?.label || "", artworkUrl: art ? art.replace(/\/\d+x\d+bb/, "/300x300bb") : null, previewUrl: a.attributes.href, durationSec: 30, genre: e.category?.attributes?.label || null }; }).filter(Boolean);
}
const ASK = {
  Telugu: ["telugu hits", "Thaman S telugu", "Devi Sri Prasad", "Anirudh telugu", "Sid Sriram telugu"], Hindi: ["bollywood hits", "Arijit Singh", "Pritam", "Shreya Ghoshal hindi"], Tamil: ["tamil hits", "Anirudh Ravichander", "A.R. Rahman tamil", "Yuvan Shankar Raja"],
  Malayalam: ["malayalam hits", "Sushin Shyam", "Vineeth Sreenivasan"], Kannada: ["kannada hits", "Arjun Janya", "Ravi Basrur kannada"], Punjabi: ["punjabi hits", "Diljit Dosanjh", "AP Dhillon", "Karan Aujla"], English: ["top hits english", "Taylor Swift", "The Weeknd", "Ed Sheeran", "Bruno Mars"],
  Pop: ["pop hits", "Dua Lipa", "Justin Bieber"], "Hip-Hop/Rap": ["hip hop hits", "Drake", "Kendrick Lamar", "DIVINE rap"], "R&B/Soul": ["r&b hits", "SZA", "Frank Ocean"], Rock: ["rock hits", "Coldplay", "Imagine Dragons", "Linkin Park"], Electronic: ["electronic dance hits", "Martin Garrix", "Alan Walker"],
  "Lo-Fi": ["lofi beats", "lofi hindi", "lofi chill"], Devotional: ["devotional telugu", "bhakti songs", "hanuman chalisa"], "K-Pop": ["BTS", "BLACKPINK", "NewJeans", "Stray Kids"], Ambient: ["ambient relaxing", "piano calm"], Acoustic: ["acoustic covers", "unplugged hindi"],
};

function fromItunes(t) {
  if (!t || !t.previewUrl) return null;
  return {
    trackId: String(t.trackId), source: "itunes", title: t.trackName, artist: t.artistName,
    artworkUrl: t.artworkUrl100 ? t.artworkUrl100.replace("100x100", "300x300") : null,
    previewUrl: t.previewUrl, durationSec: 30, genre: t.primaryGenreName || null,
  };
}


// --- Jamendo (full-length, free, Creative Commons). Needs a free client id: https://devportal.jamendo.com ---
const JAMENDO_ID = process.env.JAMENDO_CLIENT_ID || "";
const JAM_TAGS = { "Electronic": "electronic", "Hip-Hop/Rap": "hiphop", "Pop": "pop", "Alternative": "alternative", "Rock": "rock", "R&B/Soul": "rnb", "Lo-Fi": "lounge", "Ambient": "ambient", "Dance & EDM": "dance", "Acoustic": "acoustic" };
async function jamendo(params) {
  if (!JAMENDO_ID) throw new Error("JAMENDO_CLIENT_ID not set");
  const qs = new URLSearchParams({ client_id: JAMENDO_ID, format: "json", include: "musicinfo", audioformat: "mp32", ...params }).toString();
  const r = await fetch(`https://api.jamendo.com/v3.0/tracks/?${qs}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Jamendo ${r.status}`);
  const body = await r.json();
  if (body.headers && body.headers.status === "failed") throw new Error(`Jamendo: ${body.headers.error_message}`);
  return (body.results || []).map(fromJamendo).filter(Boolean);
}
function fromJamendo(t) {
  if (!t || !t.id || !t.audio || t.audio_allowed === false) return null;
  let url = String(t.audio); if (url.startsWith("http://")) url = "https://" + url.slice(7);
  return {
    trackId: `jm_${t.id}`, source: "jamendo", title: String(t.name || "Unknown song").slice(0, 120), artist: String(t.artist_name || "").slice(0, 120),
    artworkUrl: t.image ? String(t.image).replace("http://", "https://") : null, previewUrl: url,
    durationSec: Math.max(1, Math.round(Number(t.duration) || 0)) || 180, genre: t.musicinfo?.tags?.genres?.[0] || null,
  };
}

async function searchTracks(q, limit = 120) {
  q = String(q || "").trim().slice(0, 100);
  if (!q) return [];
  return cached(`s:${q.toLowerCase()}:${limit}`, 6 * HOUR, async () => unique(await several([itunesSearch(q, 120), itunesSearch(q, 60, "us"), ...(JAMENDO_ID ? [jamendo({ namesearch: q, limit: 30, order: "popularity_total" })] : [])]), limit));
}

// One chip in the picker, or today's most played.
async function trendingTracks({ genre, limit = 120 } = {}) {
  return cached(`t:${genre || ""}:${limit}`, 12 * HOUR, async () => {
    if (!genre) { const top = await topSongs().catch(e => { console.error("[music] chart:", e.message); return []; }); return top.length ? unique([top], limit) : unique([mix(await several(["telugu hits", "bollywood hits", "top hits english"].map(t => itunesSearch(t, 40))))], limit); }
    const jobs = (ASK[genre] || [genre]).map(t => itunesSearch(t, 40)); if (JAMENDO_ID && JAM_TAGS[genre]) jobs.push(jamendo({ limit: 40, order: "popularity_week", tags: JAM_TAGS[genre] }));
    return unique([mix(await several(jobs))], limit);
  });
}

// Songs for a person: what the people they follow have been using, plus more of the genres/artists
// they pick themselves, topped up with what is trending now. Anything they already used is left out.
async function suggestTracks(db, userId, followingSet, limit = 120) {
  const recent = [...(db.posts || []), ...(db.stories || [])].filter(i => i.music && i.music.trackId);
  const mine = recent.filter(i => i.userId === userId).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 12);
  const used = new Set(mine.map(i => i.music.trackId));
  const out = [], seen = new Set();
  const add = (t) => { if (t && !seen.has(t.trackId) && !used.has(t.trackId)) { seen.add(t.trackId); out.push(t); } };

  const weekAgo = Date.now() - 14 * 24 * 3600 * 1000;
  const counts = new Map();
  for (const i of recent) if (followingSet.has(i.userId) && Date.parse(i.createdAt) > weekAgo) { const c = counts.get(i.music.trackId) || { n: 0, m: i.music }; c.n++; counts.set(i.music.trackId, c); }
  const fromFriends = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 8).map(c => ({ trackId: c.m.trackId, source: String(c.m.trackId).startsWith("jm_") ? "jamendo" : "itunes", title: c.m.title, artist: c.m.artist, artworkUrl: c.m.artworkUrl, previewUrl: c.m.previewUrl, durationSec: c.m.durationSec || 30, genre: c.m.genre || null, reason: "Friends are using this" }));

  const tally = (key) => { const m = new Map(); for (const i of mine) { const v = i.music[key]; if (v) m.set(v, (m.get(v) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]); };
  const genres = tally("genre").slice(0, 2), artists = tally("artist").slice(0, 2);
  const jobs = [
    ...genres.map(g => trendingTracks({ genre: g }).then(l => l.slice(0, 25).map(t => ({ ...t, reason: `Because you like ${g}` })))),
    ...artists.map(a => searchTracks(a).then(l => l.slice(0, 15).map(t => ({ ...t, reason: `More like ${a}` })))),
    trendingTracks().then(l => l.map(t => ({ ...t, reason: "Trending now" }))),
  ];
  const settled = await Promise.allSettled(jobs);
  fromFriends.forEach(add);
  // Interleave so one source doesn't crowd out the others.
  const lists = settled.filter(s => s.status === "fulfilled").map(s => s.value);
  for (let i = 0; out.length < limit && lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) add(l[i]);
  return out.slice(0, limit);
}

// Hosts a stored stream URL may point to.
function allowedAudioHost(host) {
  return host.endsWith(".mzstatic.com") || host.endsWith(".apple.com") || host.endsWith(".jamendo.com") || host === "jamendo.com";
}

module.exports = { searchTracks, trendingTracks, suggestTracks, allowedAudioHost, GENRES };
