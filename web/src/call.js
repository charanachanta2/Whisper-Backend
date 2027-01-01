// Voice and video calls. Each pair of people has one direct connection; the person
// with the larger id always makes the offer, so the two sides never talk over each other.
import { S, set, ask, toast } from "./store.js";
import * as L from "./lib.js"; import * as Voice from "./voice.js";
let peerId = null, roomId = null, ice = [], local = null, screen = null, facing = "user", peers = new Map(), stopRing = null, lock = null, statTimer;
export const streams = new Map(); // peerId -> their picture (voices are played by voice.js)
const bump = () => set(s => ({ call: s.call && { ...s.call, tick: (s.call.tick || 0) + 1 } }));
const upd = p => set(s => ({ call: s.call && { ...s.call, ...p } }));
export const localStream = () => local;
const track = kind => (kind === "video" && screen ? screen : local)?.getTracks().find(t => t.kind === kind) || null;
const signal = (to, data) => ask("call:signal", { roomId, peerId, to, data });

function peer(id) {
  let p = peers.get(id); if (p) return p;
  const pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: "max-bundle" }); const offerer = peerId > id;
  p = { id, pc, offerer, waiting: [], q: Promise.resolve() }; peers.set(id, p); const stream = new MediaStream(); streams.set(id, stream);
  pc.onicecandidate = e => e.candidate && signal(id, { ice: e.candidate });
  pc.ontrack = e => { if (e.track.kind === "audio") { Voice.play(id, e.track); e.track.onunmute = () => { Voice.play(id, e.track); bump(); }; return bump(); } stream.getTracks().filter(t => t.kind === e.track.kind).forEach(t => stream.removeTrack(t)); stream.addTrack(e.track); e.track.onunmute = bump; bump(); };
  pc.onconnectionstatechange = () => {
    upd({ links: { ...S().call?.links, [id]: pc.connectionState } });
    clearTimeout(p.fix); if (pc.connectionState === "failed") restart(p); else if (pc.connectionState === "disconnected") p.fix = setTimeout(() => pc.connectionState !== "connected" && restart(p), 2500); else if (pc.connectionState === "connected") { p.tries = 0; Voice.resume(); if (!p.checked) { p.checked = true; setTimeout(() => check(p), 6000); } }
  };
  if (offerer) { for (const k of ["audio", "video"]) pc.addTransceiver(track(k) || k, { direction: "sendrecv", streams: local ? [local] : [] }); tune(pc); offer(p); }
  return p;
}
const offer = (p, restartIce) => (p.q = p.q.then(async () => { if (p.pc.signalingState !== "stable") return; await p.pc.setLocalDescription(await p.pc.createOffer({ iceRestart: Boolean(restartIce) })); await signal(p.id, { sdp: p.pc.localDescription }); }).catch(e => console.warn("offer", e)));
function restart(p) { if ((p.tries = (p.tries || 0) + 1) > 6) return; p.offerer ? offer(p, true) : signal(p.id, { restart: true }); }
// Voice always wins when the connection is weak; video gives way first.
async function tune(pc) { const many = peers.size > 1; for (const x of pc.getSenders()) { try { const q = x.getParameters(); if (!q.encodings?.length) continue; const v = x.track ? x.track.kind === "video" : pc.getTransceivers().find(t => t.sender === x)?.receiver.track.kind === "video"; q.encodings[0].maxBitrate = v ? (many ? 450e3 : 1.6e6) : 40e3; q.encodings[0].priority = q.encodings[0].networkPriority = v ? "low" : "high"; if (v) q.degradationPreference = "balanced"; await x.setParameters(q); } catch {} } }
async function onSignal({ roomId: r, from, data }) {
  if (r !== roomId || !peerId || !data) return; const p = peer(from), { pc } = p;
  if (data.restart) return p.offerer && offer(p, true);
  p.q = p.q.then(async () => {
    if (data.ice) { if (pc.remoteDescription) await pc.addIceCandidate(data.ice).catch(() => {}); else p.waiting.push(data.ice); return; }
    if (!data.sdp) return; if (data.sdp.type === "answer" && pc.signalingState !== "have-local-offer") return;
    await pc.setRemoteDescription(data.sdp);
    if (data.sdp.type === "offer") { for (const t of pc.getTransceivers()) { t.direction = "sendrecv"; await t.sender.replaceTrack(track(t.receiver.track.kind)); } await pc.setLocalDescription(await pc.createAnswer()); await signal(from, { sdp: pc.localDescription }); tune(pc); }
    for (const c of p.waiting.splice(0)) await pc.addIceCandidate(c).catch(() => {});
  }).catch(e => console.warn("signal", e));
}
// How loud they are right now, 0 to 1.
export const level = id => { try { return peers.get(id)?.pc.getReceivers().find(r => r.track.kind === "audio")?.getSynchronizationSources()[0]?.audioLevel || 0; } catch { return 0; } };
// Six seconds in, notes whether sound is flowing both ways (numbers only, never the sound), so a silent call can be explained from the server's log.
async function check(p) {
  if (peers.get(p.id) !== p) return; const o = { in: 0, out: 0, heard: 0, said: 0 };
  try { (await p.pc.getStats()).forEach(s => { if (s.type === "inbound-rtp" && s.kind === "audio") { o.in = s.packetsReceived; o.heard = s.totalAudioEnergy; } if (s.type === "outbound-rtp" && s.kind === "audio") o.out = s.packetsSent; if (s.type === "media-source" && s.kind === "audio") o.said = s.totalAudioEnergy; }); } catch {}
  const m = track("audio"); if (!o.out || m?.muted || m?.readyState !== "live") freshMic(); Voice.resume();
  ask("call:report", { roomId, ...o, mic: m ? `${m.readyState}${m.muted ? " muted" : ""}` : "none", player: JSON.stringify(Voice.state(p.id)), device: /iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : "other" });
}
// A phone call, Siri or another app can take the microphone away for good. Ask for it again and carry on.
let micBusy = false;
async function freshMic() { if (micBusy || !peerId || !local || document.hidden) return false; micBusy = true; try { const mine = peerId; if (micId) local.getAudioTracks().forEach(x => { x.onended = x.onmute = null; x.stop(); }); const t = (await navigator.mediaDevices.getUserMedia({ audio: micId ? { ...SOUND, deviceId: { exact: micId } } : SOUND })).getAudioTracks()[0]; if (peerId !== mine || !local) { t.stop(); return false; } local.getAudioTracks().forEach(x => { x.onended = x.onmute = null; x.stop(); local.removeTrack(x); }); t.enabled = !S().call?.muted; local.addTrack(t); watchMic(); await swap("audio", t); Voice.resume(); return true; } catch { return false; } finally { micBusy = false; } }
function watchMic() { const t = track("audio"); if (!t) return; t.onended = freshMic; t.onmute = () => setTimeout(() => t.muted && track("audio") === t && freshMic(), 2500); }
document.addEventListener("visibilitychange", () => { const t = !document.hidden && track("audio"); if (t && (t.readyState !== "live" || t.muted)) freshMic(); });
const closePeer = id => { Voice.stop(id); const p = peers.get(id); if (p) { clearTimeout(p.fix); p.pc.onconnectionstatechange = null; p.pc.close(); } peers.delete(id); streams.delete(id); };
const swap = (kind, t) => Promise.all([...peers.values()].map(p => p.pc.getTransceivers().find(x => x.receiver.track.kind === kind)?.sender.replaceTrack(t)));

const SOUND = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
// Earpiece or loudspeaker. Android moves the sound with the microphone you open ("Headset earpiece" or "Speakerphone"); iPhone lets a tap point the players at the "Receiver".
let ways = {}, micId = null;
async function findWays() { try { const d = await navigator.mediaDevices.enumerateDevices(), by = (k, re) => d.find(x => x.kind === k && re.test(x.label))?.deviceId; ways = { ear: by("audioinput", /earpiece/i), loud: by("audioinput", /speakerphone/i), receiver: by("audiooutput", /receiver|earpiece/i) }; } catch { ways = {}; } upd({ canRoute: Boolean((ways.ear && ways.loud) || ways.receiver) }); }
export const isPhone = /iPhone|Android.*Mobile/.test(navigator.userAgent);
export async function speaker() {
  const loud = S().call?.ear === true, no = () => toast(/iPhone/.test(navigator.userAgent) ? "This iPhone keeps web calls on the speaker. Update iOS, or use earphones." : "This phone doesn't let Hush change the sound. Try earphones.", true);
  if (ways.receiver) return (await Voice.route(loud ? "" : ways.receiver)) ? upd({ ear: !loud }) : no();
  if (!ways.ear || !ways.loud) return no();
  const was = micId; micId = loud ? ways.loud : ways.ear; if (await freshMic()) upd({ ear: !loud }); else { micId = was; freshMic(); no(); }
}
async function devices(video) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Calls need a secure (https) address.");
  const sound = SOUND, pic = { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
  try { return await navigator.mediaDevices.getUserMedia({ audio: sound, video: video ? pic : false }); }
  catch (e) {
    if (video && e.name !== "NotAllowedError") try { const m = await navigator.mediaDevices.getUserMedia({ audio: sound }); toast("No camera found, so you joined with voice only."); return m; } catch {}
    throw new Error(e.name === "NotAllowedError" ? "Hush can't use your microphone or camera. Allow it in your browser or phone settings, then call again." : "No microphone was found.");
  }
}
export async function join(id, { video = false, start = false, party = false } = {}) {
  if (peerId && S().call?.party && roomId !== id) leave(); // a real call takes over from a room's voice chat
  if (peerId) return roomId === id ? !party && upd({ big: true }) : toast("You're already in a call.");
  quiet(); Voice.prepare(silent => S().call && Boolean(S().call.silent) !== silent && upd({ silent })); peerId = L.uid(); roomId = id; const mine = peerId; facing = "user";
  const room = S().rooms.find(r => r.id === id);
  set({ ring: null, call: { roomId: id, name: room?.name || "Call", video, camera: video, muted: false, big: !party, party, state: start ? "calling" : "joining", peers: [], links: {} } });
  try {
    local = await devices(video); if (peerId !== mine) { local.getTracks().forEach(t => t.stop()); return; } watchMic(); micId = null; findWays();
    const r = await ask("call:join", { roomId: id, peerId, video: Boolean(local.getVideoTracks()[0]), start }); if (!r.ok) throw new Error(r.error); if (peerId !== mine) return;
    ice = r.ice; upd({ camera: Boolean(local.getVideoTracks()[0]) }); onUpdate(r.call); if (!r.call.answeredAt && !stopRing) stopRing = L.play("ring", { loop: true, name: "Signal" });
    lock = await navigator.wakeLock?.request("screen").catch(() => null);
  } catch (e) { if (peerId === mine) { toast(e, true); leave(); } }
}
export function rejoin() { if (peerId) ask("call:join", { roomId, peerId }).then(r => { if (r.ok) { onUpdate(r.call); peers.forEach(p => p.pc.connectionState !== "connected" && restart(p)); } else if (!r.offline) end("The call ended."); }); }
export const quiet = () => { stopRing?.(); stopRing = null; navigator.vibrate?.(0); clearInterval(statTimer); };
function end(why) { peerId = null; roomId = null; quiet(); [...peers.keys()].forEach(closePeer); local?.getTracks().forEach(t => t.stop()); screen?.getTracks().forEach(t => t.stop()); local = screen = null; Voice.done(); lock?.release?.().catch(() => {}); lock = null; set({ call: null }); if (why) toast(why); }
export const reset = () => { if (peerId) leave(); quiet(); };
export function leave() { if (peerId && roomId) ask("call:leave", { roomId, peerId }); end(); }
export const decline = () => { const r = S().ring; quiet(); set({ ring: null }); if (r) ask("call:decline", { roomId: r.roomId }); };
export function mute() { const m = !S().call.muted; local?.getAudioTracks().forEach(t => (t.enabled = !m)); upd({ muted: m }); ask("call:state", { roomId, peerId, muted: m }); }
export async function camera() {
  try {
    if (S().call.camera) { await swap("video", null); local.getVideoTracks().forEach(t => { t.stop(); local.removeTrack(t); }); }
    else { const m = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } } }); local.addTrack(m.getVideoTracks()[0]); await swap("video", m.getVideoTracks()[0]); }
    const on = Boolean(local.getVideoTracks()[0]); upd({ camera: on }); ask("call:state", { roomId, peerId, video: on || Boolean(screen) });
  } catch { toast("Hush can't use your camera. Allow it in your browser or phone settings.", true); }
}
export async function flip() { const was = facing; facing = facing === "user" ? "environment" : "user"; try { local.getVideoTracks().forEach(t => { t.stop(); local.removeTrack(t); }); const m = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } }); local.addTrack(m.getVideoTracks()[0]); await swap("video", m.getVideoTracks()[0]); upd({ back: facing === "environment" }); } catch { facing = was; toast("Couldn't switch cameras.", true); upd({ camera: false }); } }
export async function share() {
  const stop = async () => { screen?.getTracks().forEach(t => t.stop()); screen = null; await swap("video", track("video")); upd({ sharing: false }); ask("call:state", { roomId, peerId, video: Boolean(track("video")) }); };
  if (screen) return stop(); try { screen = await navigator.mediaDevices.getDisplayMedia({ video: true }); screen.getVideoTracks()[0].onended = stop; await swap("video", screen.getVideoTracks()[0]); upd({ sharing: true }); ask("call:state", { roomId, peerId, video: true }); } catch { screen = null; }
}
function onUpdate(c) {
  set(s => ({ calls: { ...s.calls, [c.roomId]: c } })); if (c.roomId !== roomId || !peerId) return;
  const others = c.peers.filter(p => p.peerId !== peerId), ids = new Set(others.map(p => p.peerId)); if (c.answeredAt && !S().ring) quiet();
  upd({ peers: others, answeredAt: c.answeredAt, state: c.answeredAt ? "live" : "ringing" }); others.forEach(p => peer(p.peerId)); [...peers.keys()].filter(i => !ids.has(i)).forEach(closePeer); bump();
}
export function wire(k) {
  k.on("call:ring", r => { if (peerId && !S().call?.party) return; if (S().ring?.callId === r.callId) return; quiet(); set({ ring: r }); stopRing = L.play("ring", { loop: true }); const v = () => L.buzz([500, 250, 500]); v(); statTimer = setInterval(v, 2400); });
  k.on("call:stopring", ({ roomId: r }) => { if (S().ring?.roomId === r) { quiet(); set({ ring: null }); } });
  k.on("call:update", onUpdate); k.on("call:signal", onSignal);
  k.on("call:moved", ({ roomId: r }) => r === roomId && end("This call moved to your other device."));
  k.on("call:end", ({ roomId: r, reason }) => { set(s => { const c = { ...s.calls }; delete c[r]; return { calls: c }; }); if (S().ring?.roomId === r) { quiet(); set({ ring: null }); } if (r === roomId) end(reason === "room" ? null : { declined: "They can't talk right now.", "no-answer": "No answer." }[reason] || "Call ended."); });
}
export const hear = () => Voice.resume();
