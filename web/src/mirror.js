// Sharing a screen (or just its sound, in a music room) with everyone in the room.
// The person sharing has one direct connection to each viewer, so the server carries nothing unless two people can't reach each other directly.
import { S, set, ask, toast } from "./store.js"; import { disk, post } from "./lib.js";
const MAX = 12, LINE = 9e6; // what one home connection can usually send in total
let mine = null, room = null, pic = true, ice = [], out = new Map(), into = null, asked = 0, el = null, au = null, off = null;
export const canShare = () => typeof navigator.mediaDevices?.getDisplayMedia === "function" && !/Android/.test(navigator.userAgent);
// Inside the Hush Android app, the app itself does the sharing. It opens this page with ?app=1, and the fallback address clears that if the app is gone.
{ const q = new URLSearchParams(location.search); if (q.has("app")) disk.set("androidApp", Number(q.get("app")) || 0); }
export const phoneApp = () => /Android/.test(navigator.userAgent) && Boolean(disk.get("androidApp", 0));
async function throughApp(id, picture) {
  const r = await post("/rooms-share/" + id).catch(e => { toast(e, true); }); if (!r) return; const q = new URLSearchParams({ t: r.ticket, v: picture ? 1 : 0 });
  location.href = `intent://share?${q}#Intent;scheme=hushshare;package=org.duckdns.hushappchat;S.browser_fallback_url=${encodeURIComponent(location.origin + "/?app=0")};end`;
}
export const sharing = () => Boolean(mine);
const sig = (to, data) => ask("party:signal", { id: room, to, data });
const queue = (x, f) => (x.q = (x.q || Promise.resolve()).then(f).catch(e => console.warn("mirror", e)));
const addIce = async (x, c) => { if (x.pc.remoteDescription) await x.pc.addIceCandidate(c).catch(() => {}); else x.waiting.push(c); };
const flush = async x => { for (const c of x.waiting.splice(0)) await x.pc.addIceCandidate(c).catch(() => {}); };

export async function start(id, picture = true) {
  if (phoneApp()) return throughApp(id, picture); if (mine) return; let s; const music = !picture;
  try { s = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "monitor", frameRate: { ideal: 30, max: 30 }, width: { max: 1920 }, height: { max: 1080 } }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true }, systemAudio: "include", windowAudio: "system", monitorTypeSurfaces: "include", selfBrowserSurface: "exclude", surfaceSwitching: "include" }); }
  catch (e) { if (e.name !== "NotAllowedError" && e.name !== "AbortError") toast("This device doesn't let Hush share the screen.", true); return; }
  const sound = s.getAudioTracks()[0], view = s.getVideoTracks()[0], drop = () => s.getTracks().forEach(t => t.stop());
  if (music && !sound) { drop(); return toast("No sound was shared. Choose the tab or screen with your music, and turn on the audio switch in that window.", true); }
  if (S().party?.id !== id) return drop();
  const r = await ask("party:mirror", { id, on: true, sound: Boolean(sound), video: !music }); if (!r.ok) { drop(); return toast(r.error, true); }
  mine = s; room = id; pic = !music; ice = r.ice; if (view) view.contentHint = "motion"; for (const t of s.getTracks()) t.onended = () => stop(); set({ mirroring: true });
  if (!music && !sound) toast("Sharing without sound. To add sound, start again and turn on the audio switch in that window.");
}
export function stop(quiet) {
  if (!mine) return; mine.getTracks().forEach(t => { t.onended = null; t.stop(); }); mine = null; out.forEach(x => x.pc.close()); out.clear(); set({ mirroring: false }); if (!quiet) ask("party:mirror", { id: room, on: false });
}
// After a lost connection the server has forgotten who was sharing.
export async function again() { if (!mine || S().party?.id !== room) return; const r = await ask("party:mirror", { id: room, on: true, sound: Boolean(mine.getAudioTracks()[0]), video: pic }); if (r.ok) ice = r.ice; else if (!r.offline) stop(true); }
function tune() { const n = Math.max(1, out.size), rate = Math.min(3.5e6, LINE / n); for (const x of out.values()) for (const s of x.pc.getSenders()) { if (!s.track) continue; try { const q = s.getParameters(); if (!q.encodings?.length) continue; const v = s.track.kind === "video"; q.encodings[0].maxBitrate = v ? rate : 160e3; q.encodings[0].networkPriority = v ? "low" : "high"; if (v) { q.encodings[0].scaleResolutionDownBy = Math.max(1, (s.track.getSettings().height || 720) / (n > 5 ? 540 : n > 2 ? 720 : 1080)); q.degradationPreference = "balanced"; } s.setParameters(q).catch(() => {}); } catch {} } }
function serve(to) {
  out.get(to)?.pc.close(); out.delete(to); if (out.size >= MAX) return sig(to, { full: true });
  const pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: "max-bundle" }), x = { pc, waiting: [] }; out.set(to, x); pc.onicecandidate = e => e.candidate && sig(to, { ice: e.candidate });
  pc.onconnectionstatechange = () => { if (["failed", "closed"].includes(pc.connectionState) && out.get(to) === x) { out.delete(to); pc.close(); tune(); } };
  for (const t of mine.getTracks()) if (pic || t.kind === "audio") pc.addTransceiver(t, { direction: "sendonly", streams: [mine] });
  queue(x, async () => { await pc.setLocalDescription(await pc.createOffer()); tune(); await sig(to, { sdp: pc.localDescription }); });
}
// Music sounds flat and mono unless the listener asks for stereo.
const stereo = sdp => sdp.replace(/(a=fmtp:\d+ )(minptime=10;useinbandfec=1)(?!;stereo)/g, "$1$2;stereo=1;sprop-stereo=1;maxaveragebitrate=160000");
function watch(from, sdp) {
  into?.pc.close(); const pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: "max-bundle" }), stream = new MediaStream(), x = (into = { pc, from, waiting: [], stream }); pc.onicecandidate = e => e.candidate && sig(from, { ice: e.candidate });
  pc.ontrack = e => { stream.addTrack(e.track); show(); };
  pc.onconnectionstatechange = () => { if (into !== x) return; set({ mirrorOn: pc.connectionState === "connected" }); if (pc.connectionState === "failed") { pc.close(); into = null; asked = 0; } };
  queue(x, async () => { await pc.setRemoteDescription(sdp); const a = await pc.createAnswer(); await pc.setLocalDescription({ type: "answer", sdp: stereo(a.sdp) }); await sig(from, { sdp: pc.localDescription }); await flush(x); });
}
// iPhones keep a video player silent when it has no picture, so music on its own goes to a sound player.
const player = () => (S().party?.mirror?.video === false ? au : el), other = () => (player() === au ? el : au);
function show() { const a = player(), b = other(); if (!a || !into) return; if (b?.srcObject) b.srcObject = null; if (a.srcObject !== into.stream) a.srcObject = into.stream; play(); }
const clear = () => { for (const x of [el, au]) if (x) x.srcObject = null; };
// Any tap in the room is enough for an iPhone to allow the sound.
const retry = () => into && S().mirrorTap && play();
export const play = () => player()?.play().then(() => set({ mirrorTap: false })).catch(e => e.name === "NotAllowedError" && set({ mirrorTap: true }));
export function signal({ id, from, data }) {
  if (id !== S().party?.id || !data) return; room = id;
  if (mine) { if (data.want) return serve(from); const x = out.get(from); if (!x) return; if (data.ice) return queue(x, () => addIce(x, data.ice)); if (data.sdp) queue(x, async () => { await x.pc.setRemoteDescription(data.sdp); await flush(x); }); return; }
  if (from !== S().party.mirror?.sid) return; if (data.full) { asked = Date.now() + 60e3; return toast(`Up to ${MAX} people can watch a shared screen at once.`, true); }
  if (data.sdp) return watch(from, data.sdp); const x = into; if (data.ice && x?.from === from) queue(x, () => addIce(x, data.ice));
}
// Runs while the room is open: asks for the picture when someone shares, and asks again if it got lost.
export function attach(video, audio) {
  el = video; au = audio; addEventListener("pointerup", retry); const tick = async () => {
    const p = S().party, m = p?.mirror; if (!m || m.by === S().me?.id && (mine || m.native)) { if (into) { into.pc.close(); into = null; clear(); set({ mirrorOn: false, mirrorTap: false }); } return; }
    if (into && (into.from !== m.sid || ["closed", "failed"].includes(into.pc.connectionState))) { into.pc.close(); into = null; asked = 0; } const c = into?.pc.connectionState; if (c === "connected" || Date.now() - asked < 7000) return;
    asked = Date.now(); room = p.id; const r = await ask("party:ice", { id: p.id }); if (!r.ok) return; ice = r.ice; sig(m.sid, { want: true });
  };
  const t = setInterval(tick, 700); off = () => { clearInterval(t); stop(true); into?.pc.close(); into = null; asked = 0; clear(); el = au = null; removeEventListener("pointerup", retry); set({ mirrorOn: false, mirrorTap: false }); }; return off;
}
