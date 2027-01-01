const { S, put, touch, roomsOf } = require("./state");
const { person, settingsOf, connected } = require("./social");
const { id } = require("./auth");
const messages = require("./messages");
const online = new Map(); // userId -> number of open connections
const focus = new Map(); // socketId -> { userId, roomId } : the chat each screen is looking at

const isOnline = u => (online.get(u) || 0) > 0;
const receiptsOn = u => { const x = S.users.get(u); return Boolean(x && settingsOf(x).readReceipts); };
const showsOnline = u => { const x = S.users.get(u); return Boolean(x && settingsOf(x).showOnline); };
const inChat = (userId, roomId) => [...focus.values()].some(f => f.userId === userId && f.roomId === roomId);
const member = (room, userId) => Boolean(room && room.members.includes(userId));
const otherIn = (room, me) => (room.direct ? room.members.find(u => u !== me) : null);

// Read receipts work both ways: turn yours off and you can't see other people's either.
function receipts(room, me) {
  const reads = {}, delivered = {};
  for (const u of room.members) { if (u === me) continue; delivered[u] = room.delivered?.[u] || 0; if (receiptsOn(u) && receiptsOn(me)) reads[u] = room.reads?.[u] || 0; }
  return { reads, delivered };
}
// Each person decides for themselves: their notifications from this chat then don't say who wrote or what. Nobody else is told.
const isPrivate = (room, uid) => Boolean(room.private?.[uid]);
function view(room, me) {
  const other = otherIn(room, me), o = other && S.users.get(other);
  return {
    id: room.id, direct: room.direct, name: o ? o.name : room.name, other: o ? person(o) : null, ownerId: room.ownerId,
    members: room.members.map(u => S.users.get(u)).filter(Boolean).map(person), background: room.background || null, photos: room.photos || [],
    last: room.last && room.last.ts > (room.cleared?.[me] || 0) ? room.last : null, unread: room.unread?.[me] || 0, score: room.score || 0,
    private: isPrivate(room, me), canWrite: !room.direct || Boolean(other && connected(me, other)),
    online: o ? showsOnline(other) && showsOnline(me) && isOnline(other) : false,
    inside: o ? receiptsOn(other) && receiptsOn(me) && inChat(other, room.id) : false, ...receipts(room, me),
  };
}
const listFor = me => roomsOf(me).filter(r => !r.hidden?.[me]).map(r => view(r, me)).sort((a, b) => (b.last?.ts || 0) - (a.last?.ts || 0));
function makeRoom({ direct = false, name = "", members, ownerId }) {
  return put("rooms", { id: id("room_"), name, direct, key: direct ? [...members].sort().join(":") : null, members, ownerId, background: null, last: null, reads: {}, delivered: {}, unread: {}, score: 0, cleared: {}, hidden: {}, createdAt: new Date().toISOString() });
}
const findDm = (a, b) => roomsOf(a).find(r => r.direct && r.members.includes(b));
const dm = (a, b) => findDm(a, b) || makeRoom({ direct: true, members: [a, b], ownerId: a });
const setLast = (room, m) => { room.last = m ? { id: m.id, type: m.type, text: (m.text || "").slice(0, 140), userId: m.userId, userName: m.userName, ts: m.ts } : null; };

// The glow. Talking back and forth counts; one person sending a long run of messages stops counting after 5.
function addScore(room, userId) {
  if (!room.direct) return;
  room.run = room.runBy === userId ? (room.run || 0) + 1 : 1; room.runBy = userId;
  if (room.run <= 5) room.score = (room.score || 0) + 1;
}
// Saves, delivers and bookkeeps one message. Used by chat and by calls.
async function post(io, room, data) {
  const ts = messages.nextTs();
  const m = { id: id("msg_"), roomId: room.id, reactions: [], replyTo: null, text: "", ...data, ts, createdAt: new Date(ts).toISOString() };
  room.hidden = {};
  messages.remember(m); // in the live list before anything can read it
  for (const u of room.members) if (u !== m.userId) { room.unread[u] = (room.unread[u] || 0) + 1; if (isOnline(u)) room.delivered[u] = ts; }
  room.reads[m.userId] = ts; const before = room.last; setLast(room, m);
  if (m.type !== "call") addScore(room, m.userId);
  touch("rooms", room);
  // Everyone gets it now; the sender's tick appears once it's safely stored.
  const { clientId, ...out } = m;
  for (const u of room.members) io.to(`u:${u}`).emit("msg", { message: u === m.userId ? m : out, score: room.score, unread: room.unread[u] || 0 });
  try { await messages.save(m); }
  catch (e) {
    messages.forget(m); if (room.last?.id === m.id) room.last = before; touch("rooms", room);
    for (const u of room.members) io.to(`u:${u}`).emit("msg:del", { roomId: room.id, ids: [m.id], failed: true });
    throw e;
  }
  for (const u of room.members) if (u !== m.userId) emitReceipts(io, room, u, m.userId);
  return m;
}
// Tell `toId` how far `userId` has received/read.
function emitReceipts(io, room, userId, toId) {
  const to = toId ? [toId] : room.members.filter(u => u !== userId);
  for (const t of to) io.to(`u:${t}`).emit("receipt", { roomId: room.id, userId, delivered: room.delivered?.[userId] || 0, ...(receiptsOn(userId) && receiptsOn(t) ? { read: room.reads?.[userId] || 0 } : {}) });
}
module.exports = { isPrivate, online, focus, isOnline, receiptsOn, showsOnline, inChat, member, otherIn, view, listFor, makeRoom, dm, findDm, setLast, post, emitReceipts };
