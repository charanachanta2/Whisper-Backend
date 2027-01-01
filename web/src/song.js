// Songs on posts and stories. One at a time, only the chosen part, and gone the moment you scroll past or leave the app.
import { disk } from "./lib.js"; import { S } from "./store.js";
let el = null, key = null, fade = 0;
export const muted = () => disk.get("muted", true);
// "Ambient" sound doesn't put a player on the lock screen or in the Dynamic Island, and stops with the app.
const session = type => { try { if (navigator.audioSession && !S().call) navigator.audioSession.type = type; } catch {} };
export const quietSession = () => session("ambient");
export function stopSong(k) { if (k && k !== key) return; clearInterval(fade); if (el) { el.ontimeupdate = el.onended = null; el.pause(); el.removeAttribute("src"); el.load(); } el = key = null; window.__song = false; try { if (navigator.mediaSession) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = "none"; } } catch {} session("auto"); }
export function playSong(m, k, loud) {
  if (!m || S().call || document.hidden) return stopSong(); if (!loud && muted()) return stopSong(); // silent songs aren't played at all
  if (key === k && el) return el.play().catch(() => {});
  stopSong(); key = k; window.__song = true; session("ambient"); const a = m.startSec || 0, b = m.endSec || a + 30, me = (el = new Audio()); me.preload = "auto"; me.src = m.previewUrl;
  me.onloadedmetadata = () => { if (a) me.currentTime = a; }; me.ontimeupdate = () => { if (me.currentTime >= b) me.currentTime = a; }; me.onended = () => { me.currentTime = a; me.play().catch(() => {}); }; me.play().catch(() => {});
}
export const songTime = k => (k === key && el ? el.currentTime : null);
export const pauseSong = () => el?.pause(), resumeSong = () => el?.play().catch(() => {}); export const playingSong = () => key;
document.addEventListener("visibilitychange", () => document.hidden && stopSong()); addEventListener("pagehide", () => stopSong()); addEventListener("blur", () => document.hidden && stopSong());
