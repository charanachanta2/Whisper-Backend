// Voice and video calls. Sound and video go directly between phones (WebRTC);
// the server only introduces them to each other, rings, and keeps the call list.
const crypto = require("crypto");
const config = require("./config");
const { S } = require("./state");
const { person, connected } = require("./social");
const { id } = require("./auth");
const rooms = require("./rooms");
const notify = require("./notify");
const MAX_PEERS = 6, RING_MS = 45000, GRACE_MS = 12000;
const calls = new Map(); // roomId -> call
// Voice chat in a music or streaming room is a call too, but it never rings, isn't logged, and anyone in the room can drop in and out.
const MAX_VOICES = 8; let partyRoom = () => null;
const roomFor = id => S.rooms.get(id) || partyRoom(id);

function iceServers(userId) {
  const list = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  if (config.turn.host && config.turn.secret) {
    // A relay login that only works for 12 hours.
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${userId}`;
    const credential = crypto.createHmac("sha1", config.turn.secret).update(username).digest("base64");
    list.push({ urls: [`turn:${config.turn.host}:3478?transport=udp`, `turn:${config.turn.host}:3478?transport=tcp`], username, credential });
  }
  return list;
}
const view = c => ({ id: c.id, roomId: c.roomId, video: c.video, by: c.by, startedAt: c.startedAt, answeredAt: c.answeredAt, peers: [...c.peers.values()].map(p => ({ peerId: p.peerId, user: person(S.users.get(p.userId)), muted: p.muted, video: p.video })) });
const toRoom = (io, room, ev, data) => room.members.forEach(u => io.to(`u:${u}`).emit(ev, data));

async function end(io, c, reason) {
  if (calls.get(c.roomId) !== c) return;
  calls.delete(c.roomId); clearTimeout(c.ring); for (const p of c.peers.values()) clearTimeout(p.gone);
  const room = roomFor(c.roomId); if (!room) return;
  toRoom(io, room, "call:end", { roomId: c.roomId, callId: c.id, reason });
  if (room.party) return;
  const seconds = c.answeredAt ? Math.round((Date.now() - c.answeredAt) / 1000) : 0;
  const by = S.users.get(c.by);
  await rooms.post(io, room, { userId: c.by, userName: by?.name || "", type: "call", call: { video: c.video, seconds, missed: !c.answeredAt } }).catch(e => console.error("[call] log failed:", e.message));
  // Replace the ringing alert on phones where the app is closed.
  if (!c.answeredAt) notify.push(room.members.filter(u => u !== c.by && !notify.isVisible(u)), u => ({ kind: "missed_call", title: rooms.isPrivate(room, u) ? "Hush" : by?.name || "Hush", body: c.video ? "Missed video call" : "Missed call", tag: `call-${room.id}`, roomId: room.id }));
}
function drop(io, c, peerId) {
  const p = c.peers.get(peerId); if (!p) return;
  clearTimeout(p.gone); c.peers.delete(peerId);
  const room = roomFor(c.roomId);
  if (!c.peers.size || (room?.direct && c.answeredAt && c.peers.size < 2)) return end(io, c, "ended");
  toRoom(io, room, "call:update", view(c));
}
function attach(io, socket) {
  const me = socket.user.id;
  const on = (ev, fn) => socket.on(ev, async (data, cb) => { const ack = typeof cb === "function" ? cb : () => {}; try { ack({ ok: true, ...(await fn(data || {})) }); } catch (e) { if (!e.soft) console.error(`[${ev}]`, e); ack({ ok: false, error: e.soft ? e.message : "The call didn't go through. Try again." }); } });
  const fail = m => { throw Object.assign(new Error(m), { soft: true }); };
  const mine = (roomId, peerId) => { const c = calls.get(roomId), p = c?.peers.get(peerId); return p && p.userId === me ? { c, p } : fail("This call has ended."); };

  // Starts a call, or joins the one already going.
  on("call:join", async ({ roomId, peerId, video, start }) => {
    const room = roomFor(roomId); if (!rooms.member(room, me)) fail("You're not in this chat.");
    if (room.direct && !connected(me, rooms.otherIn(room, me))) fail("You can call once you both follow each other.");
    if (!/^[\w-]{8,64}$/.test(String(peerId))) fail("Invalid call.");
    let c = calls.get(roomId);
    if (!c) {
      if (!start) fail("This call has ended.");
      if (!room.party && room.members.length < 2) fail("Add someone to this chat first.");
      c = { id: id("call_"), roomId, video: Boolean(video), by: me, startedAt: Date.now(), answeredAt: null, peers: new Map() };
      calls.set(roomId, c);
      if (room.party) { c.video = false; c.answeredAt = Date.now(); } else {
      c.ring = setTimeout(() => { if (!c.answeredAt) end(io, c, "no-answer"); }, RING_MS);
      const others = room.members.filter(u => u !== me), info = { callId: c.id, roomId, video: c.video, from: person(socket.user), group: room.direct ? null : room.name };
      others.forEach(u => io.to(`u:${u}`).emit("call:ring", info));
      notify.push(others.filter(u => !notify.isVisible(u)), u => ({ kind: "call", title: rooms.isPrivate(room, u) ? "Hush" : socket.user.name, body: c.video ? "Video call" : "Voice call", tag: `call-${roomId}`, roomId }), { ttl: 40 }); }
    }
    const was = c.peers.get(peerId);
    if (was && was.userId !== me) fail("Invalid call.");
    if (!was) for (const p of [...c.peers.values()]) if (p.userId === me) { io.to(p.sid).emit("call:moved", { roomId }); clearTimeout(p.gone); c.peers.delete(p.peerId); }
    const max = room.party ? MAX_VOICES : MAX_PEERS; if (!was && c.peers.size >= max) fail(room.party ? `Up to ${max} people can talk at once. Wait for someone to leave the voice chat.` : `Calls can have up to ${max} people.`);
    clearTimeout(was?.gone);
    c.peers.set(peerId, { peerId, userId: me, sid: socket.id, muted: was?.muted || false, video: room.party ? false : was ? was.video : Boolean(video) });
    if (!c.answeredAt && new Set([...c.peers.values()].map(p => p.userId)).size > 1) { c.answeredAt = Date.now(); clearTimeout(c.ring); }
    socket.to(`u:${me}`).emit("call:stopring", { roomId });
    toRoom(io, room, "call:update", view(c));
    return { call: view(c), ice: iceServers(me) };
  });
  // Technical numbers only: packets and loudness totals, no sound and no names.
  on("call:report", d => { const n = v => Math.round((Number(v) || 0) * 1000) / 1000, t = v => String(v || "").replace(/[^\w ":{},.-]/g, "").slice(0, 90); console.log(`[call] ${t(d.device)}: received ${n(d.in)} packets (loudness ${n(d.heard)}), sent ${n(d.out)} (loudness ${n(d.said)}), mic ${t(d.mic)}, player ${t(d.player)}`); return {}; });
  on("call:signal", ({ roomId, peerId, to, data }) => {
    const { c } = mine(roomId, peerId), t = c.peers.get(to); if (!t) return {};
    if (JSON.stringify(data || null).length > 200000) fail("Invalid call.");
    io.to(t.sid).emit("call:signal", { roomId, from: peerId, data }); return {};
  });
  on("call:state", ({ roomId, peerId, muted, video }) => { const { c, p } = mine(roomId, peerId); if (typeof muted === "boolean") p.muted = muted; if (typeof video === "boolean") p.video = video; toRoom(io, roomFor(roomId), "call:update", view(c)); });
  on("call:leave", ({ roomId, peerId }) => { const { c, p } = mine(roomId, peerId); if (!c.answeredAt && c.by === me) end(io, c, "cancelled"); else drop(io, c, p.peerId); });
  on("call:decline", ({ roomId }) => { const c = calls.get(roomId), room = roomFor(roomId); if (!c || !rooms.member(room, me)) return; socket.to(`u:${me}`).emit("call:stopring", { roomId }); if (room.direct && !c.answeredAt && c.by !== me) end(io, c, "declined"); });
  socket.on("disconnect", () => { // a short drop in signal shouldn't hang up
    for (const c of calls.values()) for (const p of c.peers.values()) if (p.sid === socket.id) p.gone = setTimeout(() => drop(io, c, p.peerId), GRACE_MS);
  });
  for (const c of calls.values()) { const room = roomFor(c.roomId); if (rooms.member(room, me)) { socket.emit("call:update", view(c)); if (!c.answeredAt && c.by !== me) socket.emit("call:ring", { callId: c.id, roomId: c.roomId, video: c.video, from: person(S.users.get(c.by)), group: room.direct ? null : room.name }); } }
}
// Used by rooms: where to look them up, who is talking, and hanging up when someone leaves or the room ends.
const use = fn => { partyRoom = fn; }, voiceOf = id => (calls.has(id) ? view(calls.get(id)) : null);
function out(io, id, userId) { const c = calls.get(id); if (!c) return; if (!userId) return end(io, c, "room"); for (const p of [...c.peers.values()]) if (p.userId === userId) { io.to(p.sid).emit("call:end", { roomId: id, reason: "room" }); drop(io, c, p.peerId); } }
module.exports = { use, voiceOf, out, attach, iceServers, calls };
