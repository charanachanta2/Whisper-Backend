import { io } from "socket.io-client";
// ---- Saved on this device
export const disk = { get(k, d = null) { try { const v = localStorage.getItem("hush." + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { v == null ? localStorage.removeItem("hush." + k) : localStorage.setItem("hush." + k, JSON.stringify(v)); } catch {} } };
const idb = () => new Promise((ok, no) => { const r = indexedDB.open("hush", 1); r.onupgradeneeded = () => r.result.createObjectStore("files"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export const files = { async get(k) { const d = await idb(); return new Promise(ok => { const r = d.transaction("files").objectStore("files").get(k); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); }); }, async set(k, v) { const d = await idb(); return new Promise((ok, no) => { const t = d.transaction("files", "readwrite"); t.objectStore("files").put(v, k); t.oncomplete = ok; t.onerror = () => no(t.error); }); } };

// ---- Server
let token = null, onSignedOut = () => {};
export const setToken = (t, f) => { token = t; if (f) onSignedOut = f; };
export async function api(method, path, body, { raw, type, auth = token } = {}) {
  let r;
  try { r = await fetch("/api" + path, { method, headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(raw ? { "content-type": type } : body ? { "content-type": "application/json" } : {}) }, body: raw || (body ? JSON.stringify(body) : undefined) }); }
  catch { throw new Error("You're offline. Check your connection and try again."); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401 && auth === token && token) onSignedOut(); throw Object.assign(new Error(d.error || "The server didn't answer. Try again in a moment."), { status: r.status }); }
  return d;
}
export const get = p => api("GET", p), post = (p, b) => api("POST", p, b), patch = (p, b) => api("PATCH", p, b), put = (p, b) => api("PUT", p, b), del = p => api("DELETE", p);
export async function secretPicture(id, small) { const r = await fetch(`/api/safe/${id}${small ? "?small=1" : ""}`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" }); if (!r.ok) throw new Error("This picture isn't available."); return URL.createObjectURL(await r.blob()); }
export function upload(blob, onProgress, to = "/api/upload") {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest(); x.open("POST", to); x.setRequestHeader("authorization", `Bearer ${token}`); x.setRequestHeader("content-type", (blob.type || "application/octet-stream").split(";")[0]);
    x.upload.onprogress = e => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? ok(d) : no(new Error(d.error || "The upload didn't go through. Try again.")); };
    x.onerror = () => no(new Error("The upload was interrupted. Try again.")); x.send(blob);
  });
}
export const connect = t => io({ auth: { token: t }, transports: ["websocket", "polling"], reconnectionDelay: 400, reconnectionDelayMax: 4000, timeout: 10000 });

// ---- Photos, videos
// Decoding through an <img> lets the phone use far less memory for its huge camera photos than reading every pixel at once.
async function picture(file) { const url = URL.createObjectURL(file); try { const i = new Image(); i.src = url; await i.decode(); return { d: i, w: i.naturalWidth, h: i.naturalHeight, done: () => URL.revokeObjectURL(url) }; } catch { URL.revokeObjectURL(url); const b = await createImageBitmap(file, { imageOrientation: "from-image" }); return { d: b, w: b.width, h: b.height, done: () => b.close() }; } }
const jpeg = async (c, q) => { const b = await new Promise(ok => c.toBlob(ok, "image/jpeg", q)); c.width = c.height = 0; return b; };
export async function shrink(file, max = 1600) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const p = await picture(file), k = Math.min(1, max / Math.max(p.w, p.h)); if (k === 1 && file.size < 400e3 && /jpeg|png|webp/.test(file.type)) { p.done(); return file; }
    const c = document.createElement("canvas"); c.width = Math.round(p.w * k); c.height = Math.round(p.h * k); c.getContext("2d").drawImage(p.d, 0, 0, c.width, c.height); p.done(); return (await jpeg(c, 0.82)) || file;
  } catch { return file; }
}
// A square cut out of a photo: x and y are the middle (0 to 1), zoom 1 shows as much as fits.
export async function square(file, { x, y, zoom }, size = 1024) { const p = await picture(file), side = Math.min(p.w, p.h) / zoom, c = document.createElement("canvas"); c.width = c.height = Math.min(size, Math.round(side)); c.getContext("2d").drawImage(p.d, x * p.w - side / 2, y * p.h - side / 2, side, side, 0, 0, c.width, c.height); p.done(); return jpeg(c, 0.88); }
// Checked after shrink(), so a big photo is fine and only a big video is refused.
export const tooBig = f => f.size > 30 * 1048576 && (f.type.startsWith("video/") ? `Videos can be up to 30 MB. This one is ${Math.ceil(f.size / 1048576)} MB.` : "That file is over 30 MB.");
export const mediaInfo = (file, url) => new Promise(ok => {
  const done = v => ok({ width: null, height: null, duration: null, ...v }); setTimeout(() => done({}), 5000);
  if (file.type.startsWith("image/")) { const i = new Image(); i.onload = () => done({ width: i.naturalWidth, height: i.naturalHeight }); i.onerror = () => done({}); i.src = url; }
  else { const v = document.createElement("video"); v.preload = "metadata"; v.onloadedmetadata = () => done({ width: v.videoWidth, height: v.videoHeight, duration: isFinite(v.duration) ? v.duration : null }); v.onerror = () => done({}); v.src = url; }
});
// The picker stays attached to the page while it's open: iPhones sometimes forget one that isn't, and the chosen photo never arrives.
let picker = null;
export const pick = (accept, multiple = false) => new Promise(ok => { picker?.remove(); const i = (picker = document.createElement("input")); i.type = "file"; i.accept = accept; i.multiple = multiple; i.style.cssText = "position:fixed;left:-99px;top:0;width:1px;height:1px;opacity:0"; i.tabIndex = -1; const end = f => { ok(f); i.remove(); if (picker === i) picker = null; }; i.onchange = () => end([...i.files]); i.oncancel = () => end([]); document.body.append(i); i.click(); });

// ---- Time
export const clock = t => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const day = t => { const d = new Date(t), n = new Date(), k = Math.round((new Date(n).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5); return k <= 0 ? "Today" : k === 1 ? "Yesterday" : k < 7 ? d.toLocaleDateString([], { weekday: "long" }) : d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) }); };
export const ago = t => { const s = (Date.now() - new Date(t)) / 1000; return s < 60 ? "now" : s < 3600 ? `${s / 60 | 0}m` : s < 86400 ? `${s / 3600 | 0}h` : s < 604800 ? `${s / 86400 | 0}d` : day(t); };
export const mmss = s => `${Math.floor((s || 0) / 60)}:${String(Math.floor((s || 0) % 60)).padStart(2, "0")}`;
export const uid = () => crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");

// ---- Sounds. Made by the app itself, so they're instant and work offline.
let ctx; const audio = () => { ctx ||= new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state !== "running") ctx.resume().catch(() => {}); return ctx; };
if (typeof window !== "undefined") ["pointerdown", "keydown"].forEach(e => window.addEventListener(e, () => { try { audio(); } catch {} }, { passive: true }));
const note = (out, { f, to, at = 0, d = 0.3, g = 0.3, type = "sine" }) => { const c = audio(), t = c.currentTime + at, o = c.createOscillator(), a = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); if (to) o.frequency.exponentialRampToValueAtTime(to, t + d * 0.6); a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + 0.008); a.gain.exponentialRampToValueAtTime(0.0005, t + d); o.connect(a).connect(out); o.start(t); o.stop(t + d + 0.05); return o; };
export const SOUNDS = {
  Drop: [{ f: 380, to: 1150, d: 0.16 }, { f: 620, to: 1700, at: 0.09, d: 0.2, g: 0.16 }], Glass: [{ f: 2093, d: 0.7, g: 0.16 }, { f: 3136, d: 0.5, g: 0.08 }, { f: 5274, d: 0.3, g: 0.04 }], Whisper: [{ f: 523, d: 0.5, g: 0.14 }, { f: 784, at: 0.1, d: 0.6, g: 0.12 }],
  Knock: [{ f: 190, to: 90, d: 0.1, g: 0.6 }, { f: 190, to: 90, at: 0.15, d: 0.1, g: 0.5 }], Chime: [{ f: 880, d: 0.5, g: 0.18 }, { f: 1108, at: 0.08, d: 0.5, g: 0.16 }, { f: 1318, at: 0.16, d: 0.7, g: 0.16 }], Pulse: [{ f: 330, d: 0.12, g: 0.24, type: "triangle" }, { f: 495, at: 0.1, d: 0.2, g: 0.24, type: "triangle" }],
};
export const RINGS = { Tide: { len: 2.6, n: [392, 494, 587, 784, 587, 494].map((f, i) => ({ f, at: i * 0.19, d: 0.8, g: 0.2 })) }, Orbit: { len: 2.2, n: [659, 988, 659, 988, 1319].map((f, i) => ({ f, at: i * 0.14, d: 0.5, g: 0.18, type: "triangle" })) }, Signal: { len: 2, n: [[440, 0], [554, 0], [440, 0.5], [554, 0.5]].map(([f, at]) => ({ f, at, d: 0.42, g: 0.16 })) } };
export const soundPrefs = () => ({ message: "Drop", activity: "Glass", ring: "Tide", volume: 0.8, vibrate: true, ...disk.get("sounds", {}) });
let custom = {};
async function sample(kind) { if (custom[kind]) return custom[kind]; const b = await files.get("sound-" + kind); if (!b) return null; try { return (custom[kind] = await audio().decodeAudioData(await b.arrayBuffer())); } catch { return null; } }
export async function setCustomSound(kind, file) { const buf = await audio().decodeAudioData(await file.arrayBuffer()); if (buf.duration > 30) throw new Error("Choose a sound of 30 seconds or less."); await files.set("sound-" + kind, file); custom[kind] = buf; }
export function play(kind, { loop = false, name } = {}) {
  let stopped = false, stop = () => { stopped = true; };
  (async () => {
    try {
      const p = soundPrefs(), pickd = name || p[kind]; if (pickd === "None") return;
      const c = audio(), out = c.createGain(); out.gain.value = p.volume; out.connect(c.destination);
      const buf = pickd === "Custom" ? await sample(kind) : null; if (stopped) return;
      if (buf) { const s = c.createBufferSource(); s.buffer = buf; s.loop = loop; s.connect(out); s.start(); stop = () => { stopped = true; try { s.stop(); } catch {} }; return; }
      if (kind === "ring") { const r = RINGS[pickd] || RINGS.Tide; const go = () => r.n.forEach(x => note(out, x)); go(); if (loop) { const t = setInterval(go, r.len * 1000); stop = () => { clearInterval(t); out.disconnect(); }; } }
      else (SOUNDS[pickd] || SOUNDS.Drop).forEach(x => note(out, x));
    } catch {}
  })();
  return () => stop();
}
// Hush's own sound: a loud breath that goes quiet over a soft low chord. With `welcome`, three rising notes come first. Answers whether the phone allowed it.
export async function hushSound(welcome) {
  const p = soundPrefs(); if (p.opening === false || p.volume <= 0) return true;
  try {
    try { const a = navigator.audioSession; if (a && a.type === "auto") { a.type = "ambient"; setTimeout(() => { if (a.type === "ambient" && !window.__song) a.type = "auto"; }, welcome ? 4200 : 2400); } } catch {}
    const c = audio(); if (c.state !== "running") await Promise.race([c.resume(), new Promise(r => setTimeout(r, 250))]).catch(() => {}); if (c.state !== "running") return false;
    const t = c.currentTime + 0.03, at = welcome ? 1.35 : 0, out = c.createGain(); out.gain.value = Math.min(1, p.volume * 1.1); out.connect(c.destination);
    if (welcome) [[293.66, 0], [440, 0.3], [587.33, 0.6], [739.99, 0.9]].forEach(([f, d]) => { note(out, { f, at: d, d: 1.6, g: 0.16 }); note(out, { f: f * 2, at: d, d: 0.8, g: 0.035 }); });
    const n = c.createBuffer(1, c.sampleRate * 1.7, c.sampleRate), b = n.getChannelData(0); for (let i = 0; i < b.length; i++) b[i] = Math.random() * 2 - 1;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = n; f.type = "bandpass"; f.Q.value = 0.9; f.frequency.setValueAtTime(3600, t + at); f.frequency.exponentialRampToValueAtTime(1100, t + at + 1.5); g.gain.setValueAtTime(0.0001, t + at); g.gain.exponentialRampToValueAtTime(0.34, t + at + 0.12); g.gain.setValueAtTime(0.34, t + at + 0.3); g.gain.exponentialRampToValueAtTime(0.0006, t + at + 1.6); s.connect(f).connect(g).connect(out); s.start(t + at); s.stop(t + at + 1.7);
    [[146.83, 0.2], [220, 0.13], [369.99, 0.07]].forEach(([q, v]) => note(out, { f: q, at: at + 0.12, d: 1.9, g: v })); return true;
  } catch { return false; }
}
export const buzz = p => { if (soundPrefs().vibrate) try { navigator.vibrate?.(p); } catch {} };

// ---- Notifications when the app is closed
export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const key = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
export async function pushOn() {
  if (!pushSupported()) throw new Error(/iPhone|iPad/.test(navigator.userAgent) ? "On iPhone, add Hush to your Home Screen first (Share, then Add to Home Screen), and open it from there." : "This browser doesn't support notifications.");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked. Allow them for Hush in your browser or phone settings.");
  const reg = await navigator.serviceWorker.ready, { key: k } = await get("/push/key");
  const old = await reg.pushManager.getSubscription(); const same = old && btoa(String.fromCharCode(...new Uint8Array(old.options.applicationServerKey || []))) === btoa(String.fromCharCode(...key(k)));
  if (old && !same) await old.unsubscribe();
  await post("/push", (same ? old : await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(k) })).toJSON());
}
export async function pushOff() { const s = await (await navigator.serviceWorker.ready).pushManager.getSubscription(); if (s) { await post("/push/off", { endpoint: s.endpoint }).catch(() => {}); await s.unsubscribe(); } }
export const pushState = async () => { if (!pushSupported() || Notification.permission !== "granted") return false; return Boolean(await (await navigator.serviceWorker.ready).pushManager.getSubscription()); };

// ---- Big files for rooms, in pieces. If the connection drops, it carries on from the last piece.
const sendPiece = (path, blob, on) => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open("PUT", "/api" + path); x.setRequestHeader("authorization", `Bearer ${token}`); x.setRequestHeader("content-type", "application/octet-stream"); x.timeout = 120e3; x.upload.onprogress = e => on(e.loaded); x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? ok(d) : no(Object.assign(new Error(d.error || "The upload stopped. Try again."), { status: x.status })); }; x.onerror = x.ontimeout = () => no(new Error("offline")); x.send(blob); });
export async function uploadBig(room, file, onProgress, stopped) {
  const { up, chunk } = await post("/rooms-files/" + room, { name: file.name, size: file.size }); let at = 0, misses = 0;
  while (at < file.size) {
    if (stopped()) { del("/rooms-files/" + up).catch(() => {}); return null; }
    try { const r = await sendPiece(`/rooms-files/${up}?at=${at}`, file.slice(at, at + chunk), n => onProgress(Math.min(1, (at + n) / file.size))); at = r.got; misses = 0; }
    catch (e) { if (e.status && e.status < 500) throw e; if (++misses > 60) throw new Error("The upload stopped because the connection is gone. Try again."); await new Promise(k => setTimeout(k, Math.min(5000, 800 * misses))); }
  }
  return up;
}
