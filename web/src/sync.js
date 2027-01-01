// Keeps this phone on the same second as everyone else in the room.
// The server says "this song was at 42s at 10:05:03". We know how far our clock is from the server's, so we know where to be now.
import { ask, S } from "./store.js";
let offset = 0, best = Infinity;
export async function setClock() { best = Infinity; for (let i = 0; i < 5; i++) { const a = Date.now(), r = await ask("party:clock", {}, 4000), b = Date.now(); if (r.ok && b - a < best) { best = b - a; offset = r.now + (b - a) / 2 - b; } await new Promise(k => setTimeout(k, 120)); } }
export const serverNow = () => Date.now() + offset;
export function placeOf(p) { const d = p.list.find(x => x.id === p.cur)?.duration, t = p.playing ? p.pos + Math.max(0, serverNow() - p.at) / 1000 : p.pos; return d ? Math.min(d, t) : t; }

// Two players with the same buttons: YouTube's own, and the phone's.
let api; const youtubeApi = () => (api ||= new Promise((ok, no) => { if (window.YT?.Player) return ok(window.YT); const was = window.onYouTubeIframeAPIReady; window.onYouTubeIframeAPIReady = () => { was?.(); ok(window.YT); }; const s = document.createElement("script"); s.src = "https://www.youtube.com/iframe_api"; s.onerror = () => { api = null; no(new Error("YouTube couldn't load. Check your connection.")); }; document.head.append(s); }));
function tube(box, on) {
  let p = null, ready = false, state = -1, id = null, dead = false;
  const make = async (v, t) => {
    const f = document.createElement("iframe"); f.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture"; f.allowFullscreen = true; f.referrerPolicy = "strict-origin-when-cross-origin"; f.title = "YouTube";
    f.src = `https://www.youtube.com/embed/${v}?${new URLSearchParams({ enablejsapi: 1, playsinline: 1, autoplay: 1, rel: 0, start: Math.floor(t), origin: location.origin })}`; box.replaceChildren(f);
    const YT = await youtubeApi(); if (dead) return;
    p = new YT.Player(f, { events: { onReady: () => { ready = true; on.ready(); }, onStateChange: e => { state = e.data; on.state({ 0: "ended", 1: "playing", 2: "paused", 3: "waiting" }[state] || "idle"); }, onAutoplayBlocked: () => on.blocked(), onError: e => on.error(e.data) } });
  };
  return {
    load(x, t) { box.hidden = false; if (!p) { id = x.video; return make(x.video, t).catch(e => on.error(e.message)); } id = x.video; state = -1; p.loadVideoById({ videoId: id, startSeconds: t }); },
    ready: () => ready, playing: () => state === 1, waiting: () => state === 3, idle: () => state === -1 || state === 5, play: () => p?.playVideo?.(), pause: () => p?.pauseVideo?.(), seek: t => p?.seekTo?.(t, true), time: () => p?.getCurrentTime?.() || 0,
    length: () => (p?.getVideoData?.().isLive ? 0 : p?.getDuration?.() || 0), live: () => Boolean(p?.getVideoData?.().isLive), nudge() {}, loud: v => ready && p.setVolume?.(v * 100), stop() { box.hidden = true; if (ready) p.stopVideo?.(); }, end() { dead = true; try { p?.destroy(); } catch {} box.replaceChildren(); },
  };
}
function own(el, on) {
  let has = false; const evs = { playing: () => on.state("playing"), pause: () => !el.ended && on.state("paused"), waiting: () => on.state("waiting"), ended: () => on.state("ended"), error: () => has && on.error("Your phone can't play this file."), loadedmetadata: () => on.ready() };
  for (const k in evs) el.addEventListener(k, evs[k]);
  return {
    load(x, t) { el.hidden = false; has = true; el.src = x.url; el.load(); const go = () => { if (t > 0.3) el.currentTime = t; }; el.addEventListener("loadedmetadata", go, { once: true }); },
    ready: () => has && el.readyState >= 1, playing: () => !el.paused && !el.ended, waiting: () => el.readyState < 3, idle: () => false, play: () => el.play().catch(e => e.name === "NotAllowedError" && on.blocked()), pause: () => el.pause(), seek: t => (el.currentTime = t), time: () => el.currentTime,
    length: () => (Number.isFinite(el.duration) ? el.duration : 0), live: () => false, nudge: r => { if (el.playbackRate !== r) el.playbackRate = r; }, loud: v => (el.volume = v), stop() { el.hidden = true; if (!has) return; has = false; el.pause(); el.removeAttribute("src"); el.load(); }, end() { for (const k in evs) el.removeEventListener(k, evs[k]); this.stop(); },
  };
}
export function follow({ box, el, tell }) {
  let item = null, held = false, blocked = false, bad = null, quiet = 0, rest = 0, lag = 0, asked = 0, was = "", sent = null, wait = null;
  const P = () => S().party, mine = (ms = 1500) => (quiet = Date.now() + ms), now = () => P()?.list.find(x => x.id === P().cur) || null;
  const show = () => { const k = JSON.stringify([held, blocked, bad]); if (k !== was) { was = k; tell({ held, blocked, bad }); } };
  const on = src => ({
    ready: () => tick(), blocked: () => { if (now()?.src === src) { blocked = true; show(); } }, error: e => { const c = now(); if (c?.src !== src) return; if ([100, 101, 150].includes(e)) return ask("party:broken", { id: P().id, item: c.id, why: e }); bad = typeof e === "string" ? e : "This video didn't load. Try another one."; show(); },
    state: v => {
      const c = now(), p = P(); if (c?.src !== src || c.id !== item) return;
      if (v === "playing") { held = blocked = false; bad = null; const d = use().length(); if (!c.duration && d > 1 && sent !== c.id) { sent = c.id; ask("party:length", { id: p.id, item: c.id, duration: d }); } if (asked) { lag = Math.min(1.5, (Date.now() - asked) / 1000); asked = 0; } }
      else if (v === "ended") ask("party:ended", { id: p.id, item: c.id });
      // Someone paused inside the player itself: only this phone stops. (A phone that leaves the app pauses too, and that isn't a choice.)
      else if (v === "paused" && p.playing && Date.now() > quiet && !document.hidden && serverNow() > p.at && !(c.duration && placeOf(p) > c.duration - 2)) held = true;
      show();
    },
  });
  const yt = tube(box, on("yt")), file = own(el, on("file")), use = () => (now()?.src === "yt" ? yt : file);
  function tick() {
    const p = P(), c = now(); if (!p || p.gone || !c) { if (item) { yt.stop(); file.stop(); item = null; } return; }
    const u = use(), w = placeOf(p);
    if (item !== c.id) { item = c.id; held = blocked = false; bad = null; asked = 0; rest = Date.now() + 2500; mine(3000); (u === yt ? file : yt).stop(); u.load(c, c.duration && w >= c.duration - 1 ? 0 : w); wait = Date.now(); return show(); }
    if (!u.ready() || bad) return;
    if (!p.playing || serverNow() < p.at - 40) { if (u.playing() && (u === file || !p.playing || u.time() > w + 0.2)) { mine(); u.pause(); } else if (!p.playing && Date.now() > rest && Math.abs(u.time() - w) > 0.5 && !(c.duration && w >= c.duration - 1)) { rest = Date.now() + 2500; mine(); u.seek(w); } return; }
    if (held || blocked || (c.duration && w >= c.duration - 0.2)) return;
    if (!u.playing()) { if (u.waiting() && u === yt) return; if (u === yt && u.idle() && Date.now() - wait > 6000) { blocked = true; return show(); } mine(); u.play(); return; }
    if (u.live() || Date.now() < rest) return; const d = u.time() - w;
    if (u === file) { if (Math.abs(d) < 0.06) return u.nudge(1); if (Math.abs(d) < 0.4) return u.nudge(d > 0 ? 0.95 : 1.05); u.nudge(1); }
    else if (Math.abs(d) < 0.35) return;
    rest = Date.now() + 2500; mine(2500 + (d > 0 ? d * 1000 : 0));
    if (d > 0 && d < 3) { u.pause(); setTimeout(() => now()?.id === c.id && P()?.playing && u.play(), d * 1000); return; } // a little ahead: wait instead of loading again
    asked = Date.now(); u.seek(w + lag);
  }
  const t = setInterval(tick, 400), back = () => { if (!document.hidden) { mine(2500); rest = Date.now() + 600; setClock().then(tick); } }; document.addEventListener("visibilitychange", back); setClock().then(tick); const c = setInterval(setClock, 60e3);
  return { tick, loud(v) { yt.loud(v); file.loud(v); }, catchUp() { held = blocked = false; bad = null; mine(2500); rest = Date.now() + 800; use().play(); show(); }, end() { clearInterval(t); clearInterval(c); document.removeEventListener("visibilitychange", back); yt.end(); file.end(); } };
}
