import { useSyncExternalStore } from "react";
import * as L from "./lib.js";
import * as Call from "./call.js"; import * as Mirror from "./mirror.js";
const { disk, get, post } = L;

let s = { accounts: disk.get("accounts", []), me: null, token: null, tab: "chats", stack: [], rooms: [], roomsReady: false, msgs: {}, typing: {}, unreadActivity: 0, online: false, toast: null, banner: null, ring: null, call: null, calls: {}, feed: 0, prefs: { theme: "system", lite: false, ...disk.get("prefs", {}) }, install: null, parties: [], party: null, partyChat: [], partyFile: null };
const subs = new Set();
export const S = () => s;
export const set = p => { s = { ...s, ...(typeof p === "function" ? p(s) : p) }; subs.forEach(f => f()); };
export const useStore = sel => useSyncExternalStore(f => (subs.add(f), () => subs.delete(f)), () => sel(s));
let socket = null, toastTimer, bannerTimer;
export const toast = (text, bad) => { clearTimeout(toastTimer); set({ toast: { text: text?.message || text, bad: bad ?? text instanceof Error, k: Date.now() } }); toastTimer = setTimeout(() => set({ toast: null }), 3800); };
export const tryIt = async (fn, done) => { try { const r = await fn(); if (done) toast(done); return r; } catch (e) { toast(e, true); } };
export const ask = (ev, d, ms = 12000) => (socket?.connected ? socket.timeout(ms).emitWithAck(ev, d).catch(() => ({ ok: false, error: "No answer from the server. Check your connection." })) : Promise.resolve({ ok: false, offline: true, error: "You're offline. This will work once you're connected." }));
export const act = async (ev, d) => { const r = await ask(ev, d); if (!r.ok) toast(r.error, true); return r; };
export const setPrefs = p => { const prefs = { ...s.prefs, ...p }; disk.set("prefs", prefs); set({ prefs }); applyLook(); };
export function applyLook() { const d = s.prefs.theme === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : s.prefs.theme === "dark"; const h = document.documentElement; h.dataset.theme = d ? "dark" : "light"; h.dataset.lite = s.prefs.lite ? "1" : ""; document.querySelector('meta[name="theme-color"]').content = d ? "#0a0a0b" : "#ffffff"; }

// ---- Screens. Each one is a browser history entry, so the phone's back gesture works.
const closers = [];
export const addCloser = f => { closers.push(f); return () => { const i = closers.indexOf(f); if (i >= 0) closers.splice(i, 1); }; };
export const go = (name, props = {}) => { const k = L.uid(); set({ stack: [...s.stack, { k, name, props }] }); history.pushState({ n: s.stack.length }, ""); seen(); };
export const back = () => (s.stack.length ? history.back() : null);
export const setTab = tab => { set({ tab }); };
addEventListener("popstate", e => { const n = e.state?.n || 0; if (closers.length && n < s.stack.length) { closers.at(-1)(); history.pushState({ n: s.stack.length }, ""); return; } if (n < s.stack.length) { set({ stack: s.stack.slice(0, n) }); seen(); } });
export const openChat = id => { const top = s.stack.at(-1); if (top?.name === "chat" && top.props.id === id) return; if (top?.name === "chat") { set({ stack: [...s.stack.slice(0, -1), { k: L.uid(), name: "chat", props: { id } }] }); seen(); } else go("chat", { id }); loadRoom(id); };
export const openDm = async userId => { const r = await tryIt(() => post(`/dm/${userId}`)); if (r) { putRoom(r.room); openChat(r.room.id); } };
const currentRoom = () => { for (let i = s.stack.length - 1; i >= 0; i--) if (s.stack[i].name === "chat") return i === s.stack.length - 1 ? s.stack[i].props.id : null; return null; };

// ---- Chats
const keep = () => { if (!s.me) return; const ids = s.rooms.slice(0, 12).map(r => r.id); disk.set("cache." + s.me.id, { rooms: s.rooms.slice(0, 60), msgs: Object.fromEntries(ids.filter(i => s.msgs[i]).map(i => [i, s.msgs[i].list.filter(m => !m.local).slice(-25)])) }); };
let keepTimer; const keepSoon = () => { clearTimeout(keepTimer); keepTimer = setTimeout(keep, 1500); };
const sorted = l => [...l].sort((a, b) => (b.last?.ts || 0) - (a.last?.ts || 0));
export const putRoom = r => { set({ rooms: sorted([r, ...s.rooms.filter(x => x.id !== r.id)]) }); keepSoon(); };
const editRoom = (id, f) => set({ rooms: sorted(s.rooms.map(r => (r.id === id ? { ...r, ...f(r) } : r))) });
const editMsgs = (id, f) => { const m = s.msgs[id] || { list: [], more: true, ready: false }; set({ msgs: { ...s.msgs, [id]: { ...m, ...f(m) } } }); keepSoon(); };
const merge = (a, b) => { const m = new Map(a.map(x => [x.id, x])); for (const x of b) { m.set(x.id, x); if (x.clientId) m.delete(x.clientId); } return [...m.values()].sort((x, y) => x.ts - y.ts); };
export async function loadRooms() { const r = await get("/rooms"); set({ rooms: r.rooms, roomsReady: true }); keepSoon(); }
export async function loadRoom(id) { try { const r = await get(`/rooms/${id}/messages`); const have = s.msgs[id]?.list || [], first = r.messages[0]?.ts || 0; const mid = new Set(r.messages.map(m => m.id)); const overlap = have.some(m => mid.has(m.id)); editMsgs(id, () => ({ list: merge(have.filter(m => m.local || (overlap && m.ts < first)), r.messages), more: overlap && s.msgs[id]?.ready ? s.msgs[id].more : r.more, ready: true })); putRoom(r.room); } catch (e) { if (e.status === 404) { set({ rooms: s.rooms.filter(x => x.id !== id) }); } else if (!s.msgs[id]) toast(e, true); } }
const older = new Set();
export async function loadOlder(id) { const m = s.msgs[id]; if (!m?.ready || !m.more || older.has(id)) return; older.add(id); try { const first = m.list.find(x => !x.local); const r = await get(`/rooms/${id}/messages?before=${first?.ts || ""}`); editMsgs(id, x => ({ list: merge(r.messages, x.list), more: r.more })); } catch {} finally { older.delete(id); } }

// ---- Sending. A message shows at once, waits if you're offline, and is never sent twice.
const saveOutbox = () => disk.set("outbox." + s.me.id, Object.values(s.msgs).flatMap(m => m.list).filter(m => m.local && !m.blob).map(({ progress, ...m }) => m));
const editLocal = (m, p) => editMsgs(m.roomId, x => ({ list: x.list.map(y => (y.id === m.id ? { ...y, ...p } : y)) }));
export function send(roomId, d) {
  const id = L.uid(); const room = s.rooms.find(r => r.id === roomId);
  const m = { id, clientId: id, local: true, roomId, userId: s.me.id, userName: s.me.name, type: "text", text: "", reactions: [], ...d, ts: Math.max(Date.now(), (s.msgs[roomId]?.list.at(-1)?.ts || 0) + 1) };
  editMsgs(roomId, x => ({ list: [...x.list, m], ready: x.ready })); if (room) editRoom(roomId, () => ({ last: { ...m, type: m.type } })); saveOutbox(); deliver(m);
}
const busy = new Set();
async function deliver(m0) {
  if (busy.has(m0.id)) return; busy.add(m0.id);
  const find = () => s.msgs[m0.roomId]?.list.find(x => x.id === m0.id); let m = find(); if (!m) return busy.delete(m0.id);
  editLocal(m, { failed: false });
  try {
    if (m.blob && !m.uploaded) { const up = await L.upload(m.blob, p => editLocal(m, { progress: p })); editLocal(m, { uploaded: true, progress: 1, media: { ...m.media, ...up, width: up.width || m.media.width, height: up.height || m.media.height, local: m.media.local } }); m = find(); if (!m) return; }
    const { local, ...media } = m.media || {};
    const r = await ask("send", { roomId: m.roomId, clientId: m.clientId, type: m.type, text: m.text, ...(m.media ? { media } : {}), ...(m.music ? { music: m.music } : {}), ...(m.share ? { share: m.share } : {}), replyTo: m.replyTo?.id });
    if (r.ok) receive({ message: { ...r.message, clientId: m.clientId } }); else if (!r.offline || m.blob) editLocal(m, { failed: r.final ? "final" : true, why: r.error });
  } catch (e) { editLocal(m, { failed: true, why: e.message }); } finally { busy.delete(m0.id); saveOutbox(); }
}
export const retry = m => deliver(m);
export const discard = m => { editMsgs(m.roomId, x => ({ list: x.list.filter(y => y.id !== m.id) })); saveOutbox(); };
const flush = () => Object.values(s.msgs).flatMap(m => m.list).filter(m => m.local && m.failed !== "final").sort((a, b) => a.ts - b.ts).forEach(deliver);

function receive({ message: m, score, unread }) {
  const mine = m.userId === s.me.id, had = s.msgs[m.roomId]?.list.find(x => x.clientId && x.clientId === m.clientId);
  if (had?.media?.local && m.media) m = { ...m, media: { ...m.media, local: had.media.local } };
  if (s.msgs[m.roomId] || s.rooms.some(r => r.id === m.roomId)) editMsgs(m.roomId, x => ({ list: merge(x.list, [m]) }));
  if (!s.rooms.some(r => r.id === m.roomId)) { loadRooms().catch(() => {}); }
  else editRoom(m.roomId, r => ({ last: !r.last || m.ts >= r.last.ts || r.last.clientId === m.clientId ? m : r.last, ...(score != null ? { score } : {}), ...(unread != null ? { unread } : {}) }));
  if (mine) return;
  clearTyping(m.roomId, m.userId);
  if (document.visibilityState === "visible" && currentRoom() === m.roomId) { socket?.emit("read", { roomId: m.roomId }); editRoom(m.roomId, () => ({ unread: 0 })); if (m.type !== "call") L.play("message", {}); }
  else if (m.type !== "call") { L.play("message"); L.buzz([40, 30, 60]); const r = s.rooms.find(x => x.id === m.roomId); showBanner(r?.private ? { kind: "message", roomId: m.roomId, title: "Hush", body: "New message" } : { kind: "message", roomId: m.roomId, user: r?.members.find(u => u.id === m.userId), score: r?.score, title: r?.direct === false ? `${m.userName} · ${r.name}` : m.userName, body: summary(m) }); }
}
export const summary = m => (!m ? "Say hello" : m.type === "text" || (m.type === "share" && m.text) ? m.text : m.type === "share" ? "Shared a moment" : { image: "Photo", video: "Video", audio: "Voice message", music: "Song", file: "File" }[m.type] || (m.call?.missed ? "Missed call" : "Call"));
const showBanner = b => { if (document.visibilityState !== "visible" || s.call?.big) return; clearTimeout(bannerTimer); set({ banner: { ...b, k: Date.now() } }); bannerTimer = setTimeout(() => set({ banner: null }), 4500); };
const typingTimers = {};
function clearTyping(roomId, userId) { const t = { ...(s.typing[roomId] || {}) }; if (t[userId]) { delete t[userId]; set({ typing: { ...s.typing, [roomId]: t } }); } }

// Tells the server which chat is on screen: marks it read and lights the glow for the other person.
export function seen() {
  const on = document.visibilityState === "visible", roomId = currentRoom();
  socket?.emit("visible", { on, roomId: on ? roomId : null });
  if (on && roomId) { editRoom(roomId, () => ({ unread: 0 })); navigator.serviceWorker?.ready?.then(r => r.getNotifications({ tag: "room-" + roomId })).then(l => l?.forEach(n => n.close())).catch(() => {}); }
  if (on) badge();
}
const badge = () => { const n = s.rooms.reduce((a, r) => a + (r.unread || 0), 0); try { n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.(); } catch {} };
document.addEventListener("visibilitychange", () => { if (s.me) { if (document.visibilityState === "visible" && socket && !socket.connected) socket.connect(); seen(); } });
addEventListener("online", () => socket && !socket.connected && socket.connect());

export async function joinParty(id) { const r = await ask("party:join", { id }); if (r.ok) set({ calls: { ...s.calls, [id]: r.voice || undefined }, party: { ...r.party, heard: performance.now() }, partyChat: r.chat, partySearch: r.search }); else if (!r.offline) { toast(r.error, true); if (s.party?.id === id) set({ party: { ...s.party, gone: true } }); } return r; }
export const leaveParty = id => { if (s.party?.id === id) { if (s.call?.party && s.call.roomId === id) Call.leave(); ask("party:leave", { id }); set({ party: null, partyChat: [] }); } };
// ---- Accounts
const saveAccounts = a => { disk.set("accounts", a); set({ accounts: a }); };
export const setMe = user => { set({ me: user }); saveAccounts(s.accounts.map(a => (a.user.id === user.id ? { ...a, user } : a))); };
export const replaceToken = (token, user) => { saveAccounts(s.accounts.map(a => (a.user.id === user.id ? { token, user } : a))); start(token, user); };
export function signIn(token, user) { saveAccounts([{ token, user }, ...s.accounts.filter(a => a.user.id !== user.id)]); start(token, user); }
export const switchTo = id => { const a = s.accounts.find(x => x.user.id === id); if (a) start(a.token, a.user); };
export async function signOut() { await L.pushOff().catch(() => {}); drop(); }
function drop() { const id = s.me?.id; if (id) { disk.set("cache." + id, null); disk.set("outbox." + id, null); } const rest = s.accounts.filter(a => a.user.id !== id); saveAccounts(rest); if (rest[0]) start(rest[0].token, rest[0].user); else stop(); }
function stop() { socket?.removeAllListeners(); socket?.disconnect(); socket = null; Call.reset(); L.setToken(null); disk.set("current", null); set({ me: null, token: null, rooms: [], roomsReady: false, msgs: {}, stack: [], typing: {}, ring: null, call: null, calls: {}, parties: [], party: null, partyChat: [], tab: "chats", unreadActivity: 0, online: false }); }
export async function start(token, user) {
  const pushWas = s.me && s.me.id !== user.id && (await L.pushState().catch(() => false));
  stop(); disk.set("current", user.id); L.setToken(token, () => { toast("You were signed out. Sign in again."); drop(); });
  const c = disk.get("cache." + user.id, {}), out = disk.get("outbox." + user.id, []);
  const msgs = Object.fromEntries(Object.entries(c.msgs || {}).map(([k, list]) => [k, { list, more: true, ready: false }]));
  for (const m of out) (msgs[m.roomId] ||= { list: [], more: true, ready: false }).list.push(m);
  set({ me: user, token, rooms: c.rooms || [], roomsReady: Boolean(c.rooms), msgs });
  socket = L.connect(token); wire(socket);
  refresh(); if (pushWas) L.pushOn().catch(() => {});
}
export async function refresh() { await Promise.allSettled([loadRooms(), get("/me").then(r => setMe(r.user)), get("/activity").then(r => set({ unreadActivity: r.unread }))]); badge(); }
let first = true;
function wire(k) {
  first = true;
  k.on("connect", () => { set({ online: true }); seen(); flush(); ask("parties", {}).then(r => r.ok && set({ parties: r.parties })); (s.party && !s.party.gone ? joinParty(s.party.id) : Promise.resolve()).then(() => { Call.rejoin(); Mirror.again(); }); if (!first) { refresh(); const r = currentRoom(); if (r) loadRoom(r); set({ feed: s.feed + 1 }); } first = false; });
  k.on("disconnect", why => { set({ online: false }); if (why === "io server disconnect") setTimeout(() => socket === k && get("/me").then(() => k.connect()).catch(() => {}), 500); });
  k.on("connect_error", e => { set({ online: false }); if (e.message === "unauthorized") get("/me").catch(() => {}); });
  k.on("msg", receive);
  k.on("msg:edit", d => { editMsgs(d.roomId, x => ({ list: x.list.map(m => (m.id === d.id ? { ...m, text: d.text, editedAt: d.editedAt } : m.replyTo?.id === d.id ? { ...m, replyTo: { ...m.replyTo, text: d.text.slice(0, 140) } } : m)) })); editRoom(d.roomId, r => (r.last?.id === d.id ? { last: { ...r.last, text: d.text } } : {})); });
  k.on("msg:del", d => { const ids = new Set(d.ids); editMsgs(d.roomId, x => ({ list: x.list.filter(m => !ids.has(m.id)).map(m => (ids.has(m.replyTo?.id) ? { ...m, replyTo: { ...m.replyTo, type: "deleted", text: "" } } : m)) })); if ("last" in d) editRoom(d.roomId, () => ({ last: d.last })); });
  k.on("msg:react", d => editMsgs(d.roomId, x => ({ list: x.list.map(m => (m.id === d.id ? { ...m, reactions: d.reactions } : m)) })));
  k.on("receipt", d => editRoom(d.roomId, r => ({ delivered: { ...r.delivered, [d.userId]: d.delivered }, ...(d.read != null ? { reads: { ...r.reads, [d.userId]: d.read } } : {}) })));
  k.on("read", d => { editRoom(d.roomId, () => ({ unread: 0 })); badge(); });
  k.on("presence", d => editRoom(d.roomId, () => ({ online: d.online })));
  k.on("inside", d => editRoom(d.roomId, () => ({ inside: d.inside })));
  k.on("background", d => { editRoom(d.roomId, () => ({ background: d.value, photos: d.photos })); if (d.by !== s.me.id && currentRoom() === d.roomId) toast(`${d.byName} changed the background`); });
  k.on("room", putRoom);
  k.on("room:gone", d => { const r = { ...s.msgs }; delete r[d.roomId]; set({ rooms: s.rooms.filter(x => x.id !== d.roomId), msgs: r }); });
  k.on("typing", d => { const key = d.roomId + d.userId; clearTimeout(typingTimers[key]); if (!d.typing) return clearTyping(d.roomId, d.userId); set({ typing: { ...s.typing, [d.roomId]: { ...s.typing[d.roomId], [d.userId]: d.name } } }); typingTimers[key] = setTimeout(() => clearTyping(d.roomId, d.userId), 5000); });
  k.on("notify", n => { set({ unreadActivity: s.unreadActivity + 1, feed: s.feed + 1 }); L.play("activity"); showBanner(s.me.settings.privateAlerts && n.kind !== "storage" ? { kind: "activity", title: "Hush", body: "New activity" } : { kind: "activity", title: n.title, body: n.body }); });
  k.on("parties", l => set({ parties: l })); k.on("party", p => s.party?.id === p.id && p.rev > s.party.rev && set({ party: { ...p, heard: performance.now() } })); k.on("party:say", d => s.party?.id === d.id && set({ partyChat: [...s.partyChat, d.message].slice(-100) }));
  k.on("party:gone", d => s.party?.id === d.id && set({ party: { ...s.party, gone: true } })); k.on("party:signal", Mirror.signal); k.on("party:file", d => set({ partyFile: d }));
  k.on("feed", () => set({ feed: s.feed + 1 }));
  Call.wire(k);
}
export function boot() {
  applyLook(); matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
  history.replaceState({ n: 0 }, "");
  const q = new URLSearchParams(location.search), a = s.accounts.find(x => x.user.id === disk.get("current")) || s.accounts[0];
  const link = { invite: q.get("invite"), admin: q.get("admin"), room: q.get("room"), activity: q.get("activity") };
  if (location.search) history.replaceState({ n: 0 }, "", "/"); // keep invitation codes out of the address bar
  set({ link }); if (a) start(a.token, a.user).then(() => { if (link.room) openChat(link.room); else if (link.activity) go("activity"); });
  navigator.serviceWorker?.addEventListener("message", e => { if (e.data?.type === "open" && s.me) { const d = e.data.data; d.roomId ? openChat(d.roomId) : go("activity"); } });
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); set({ install: e }); }); addEventListener("appinstalled", () => set({ install: null }));
  if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("/sw.js").catch(() => {});
}
