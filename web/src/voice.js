// Plays the other people's voices. Each one gets a plain <audio> player of its own: iPhones keep a hidden or pictureless
// video player silent, and go quiet if the same voice is also sent through the Web Audio system, so neither is used here.
let sink = "", free = [], used = new Map(), box = null, onBlocked = () => {};
const make = () => { const a = document.createElement("audio"); a.autoplay = true; a.setAttribute("playsinline", ""); box ||= document.body.appendChild(Object.assign(document.createElement("div"), { hidden: true })); box.append(a); return a; };
const session = type => { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} };
// Called straight from the tap that starts or answers a call: players touched by a tap are allowed to make sound later.
export function prepare(blocked) { onBlocked = blocked; session("play-and-record"); while (free.length < 5) free.push(make()); for (const a of free) { a.srcObject = new MediaStream(); a.play().catch(() => {}); } }
async function start(id) { const u = used.get(id); if (!u) return; try { await u.el.play(); u.error = null; } catch (e) { if (e.name === "AbortError") return; u.error = e.name; } onBlocked([...used.values()].some(x => x.error)); }
export function play(id, track) {
  let u = used.get(id); if (!u) used.set(id, (u = { el: free.pop() || make(), error: null }));
  if (u.track === track && !u.el.paused) return; u.track = track; u.el.muted = false; u.el.volume = 1; u.el.srcObject = new MediaStream([track]); if (sink && u.el.setSinkId) u.el.setSinkId(sink).catch(() => {}); start(id);
}
export const resume = () => { for (const [id, u] of used) if (u.error || u.el.paused) start(id); };
export function stop(id) { const u = used.get(id); if (!u) return; used.delete(id); u.el.pause(); u.el.srcObject = null; free.push(u.el); }
// iPhone (iOS 18.4 and newer): the players can be pointed at the earpiece, but only straight from a tap.
export async function route(id) { const all = [...used.values()].map(u => u.el); if (!all.length || !all[0].setSinkId) return false; const r = await Promise.allSettled(all.map(e => e.setSinkId(id))); if (r.some(x => x.status === "rejected")) return false; sink = id; resume(); return true; }
export function done() { sink = ""; [...used.keys()].forEach(stop); session("auto"); }
export const state = id => { const u = used.get(id); return u ? { playing: !u.el.paused && u.el.currentTime > 0, error: u.error } : null; };
for (const e of ["pointerup", "pageshow"]) window.addEventListener(e, () => used.size && resume());
document.addEventListener("visibilitychange", () => !document.hidden && used.size && resume());
