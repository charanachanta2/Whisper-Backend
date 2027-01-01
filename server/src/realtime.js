const { Server } = require("socket.io");
const config = require("./config");
const { S, touch, roomsOf } = require("./state");
const { userFor } = require("./auth");
const { person, settingsOf, connected, canViewItem } = require("./social");
const messages = require("./messages");
const notify = require("./notify");
const rooms = require("./rooms");
const calls = require("./calls"), party = require("./party");
const storage = require("./storage");
const EDIT_MS = 5 * 60e3;
const MUSIC = /^https:\/\/(open\.spotify\.com|spotify\.link|music\.apple\.com|music\.youtube\.com|soundcloud\.com|on\.soundcloud\.com)\//i;

const ownMedia = url => typeof url === "string" && url.length < 600 && (/^\/uploads\/[\w.-]+$/.test(url) || Boolean(storage.keyFromUrl(url)));
function cleanMedia(m) {
  if (!m || !ownMedia(m.url)) return null;
  const n = (v, max) => (Number(v) > 0 && Number(v) <= max ? Math.round(Number(v) * 10) / 10 : null);
  return { url: m.url, thumbUrl: ownMedia(m.thumbUrl) ? m.thumbUrl : null, mime: String(m.mime || "").slice(0, 80), width: n(m.width, 20000), height: n(m.height, 20000), name: m.name ? String(m.name).slice(0, 120) : null, size: n(m.size, 1e9) || 0, duration: n(m.duration, 36000), ...(Array.isArray(m.wave) ? { wave: m.wave.slice(0, 48).map(v => Math.max(0, Math.min(1, Number(v) || 0))) } : {}) };
}
const quote = m => ({ id: m.id, userId: m.userId, userName: m.userName, type: m.type, text: (m.type === "music" ? m.music?.title || "" : m.text || "").slice(0, 140) });

function start(server) {
  const io = new Server(server, {
    serveClient: false, transports: ["websocket", "polling"], pingInterval: 20000, pingTimeout: 20000, maxHttpBufferSize: 1e6,
    // Same address as the app by default, so no other website can connect.
    cors: config.origins.length ? { origin: config.origins } : undefined, connectionStateRecovery: undefined,
  });
  io.use((socket, next) => { const k = socket.handshake.auth?.share; if (k) { const t = party.redeem(k); if (!t) return next(new Error("ended")); socket.user = t.user; socket.share = t.party; return next(); } const u = userFor(socket.handshake.auth?.token); if (!u) return next(new Error("unauthorized")); socket.user = u; next(); });

  const friendsOnline = (userId, online) => { if (!rooms.showsOnline(userId)) return; for (const r of roomsOf(userId)) if (r.direct) { const o = rooms.otherIn(r, userId); if (rooms.showsOnline(o)) io.to(`u:${o}`).emit("presence", { roomId: r.id, userId, online }); } };
  const sayInside = (userId, roomId, inside) => { const r = S.rooms.get(roomId); if (!r?.direct) return; const o = rooms.otherIn(r, userId); if (!inside || (rooms.receiptsOn(userId) && rooms.receiptsOn(o))) io.to(`u:${o}`).emit("inside", { roomId, userId, inside }); };

  io.on("connection", socket => {
    if (socket.share) return party.attachShare(io, socket); // the Android app, sharing a screen: nothing else is open to it
    const me = socket.user.id;
    socket.join(`u:${me}`);
    const n = (rooms.online.get(me) || 0) + 1; rooms.online.set(me, n);
    if (n === 1) friendsOnline(me, true);
    for (const r of roomsOf(me)) if (r.last && r.last.userId !== me && (r.delivered[me] || 0) < r.last.ts) { r.delivered[me] = r.last.ts; touch("rooms", r); rooms.emitReceipts(io, r, me); }

    const on = (ev, fn) => socket.on(ev, async (data, cb) => {
      const ack = typeof cb === "function" ? cb : () => {};
      try { ack({ ok: true, ...(await fn(data && typeof data === "object" ? data : {})) }); }
      catch (e) { if (!e.soft) console.error(`[${ev}]`, e); ack({ ok: false, final: Boolean(e.soft), error: e.soft ? e.message : "That didn't go through. Try again." }); }
    });
    const fail = m => { throw Object.assign(new Error(m), { soft: true }); };
    const roomOf = roomId => { const r = S.rooms.get(String(roomId)); return rooms.member(r, me) ? r : fail("You're not in this chat."); };
    const tell = (room, ev, d) => room.members.forEach(u => io.to(`u:${u}`).emit(ev, d));

    function look(roomId) { // which chat this screen shows right now
      const old = rooms.focus.get(socket.id)?.roomId;
      if (old === roomId) return;
      rooms.focus.delete(socket.id);
      if (old && !rooms.inChat(me, old)) sayInside(me, old, false);
      if (roomId) { const was = rooms.inChat(me, roomId); rooms.focus.set(socket.id, { userId: me, roomId }); if (!was) sayInside(me, roomId, true); }
    }
    function read(r) {
      const ts = r.last?.ts || 0; if (!r.unread[me] && (r.reads[me] || 0) >= ts) return;
      r.unread[me] = 0; r.reads[me] = Math.max(r.reads[me] || 0, ts); r.delivered[me] = Math.max(r.delivered[me] || 0, ts); touch("rooms", r);
      rooms.emitReceipts(io, r, me); socket.to(`u:${me}`).emit("read", { roomId: r.id });
    }
    on("visible", ({ on: yes, roomId }) => { notify.setVisible(me, socket.id, Boolean(yes)); if (!yes) look(null); else { const r = roomId && S.rooms.get(String(roomId)); if (rooms.member(r, me)) { look(r.id); read(r); } else look(null); } });
    on("read", ({ roomId }) => read(roomOf(roomId)));
    on("typing", ({ roomId, typing }) => { const r = roomOf(roomId); r.members.forEach(u => { if (u !== me) io.to(`u:${u}`).emit("typing", { roomId: r.id, userId: me, name: socket.user.name, typing: Boolean(typing) }); }); });

    on("send", async d => {
      const r = roomOf(d.roomId); if (r.direct && !connected(me, rooms.otherIn(r, me))) fail("You can text once you both follow each other.");
      const clientId = /^[\w-]{8,64}$/.test(String(d.clientId || "")) ? String(d.clientId) : null;
      const data = { userId: me, userName: socket.user.name, type: "text", text: String(d.text || "").trim().slice(0, 4000), ...(clientId ? { clientId } : {}) };
      if (d.type === "music") { const u = String(d.music?.url || ""); if (!MUSIC.test(u) || u.length > 600) fail("That music link isn't supported."); Object.assign(data, { type: "music", music: { url: u, title: String(d.music.title || "").slice(0, 120), artist: String(d.music.artist || "").slice(0, 120), artworkUrl: null } }); }
      else if (d.type === "share") { // a post or story sent into a chat. Only its id travels: each person sees it only if they're allowed to.
        const kind = d.share?.kind === "story" ? "story" : "post", x = (kind === "story" ? S.stories : S.posts).get(String(d.share?.id)); if (!x || !canViewItem(me, x) || (kind === "story" && x.expiresAt <= Date.now())) fail("This isn't available any more.");
        Object.assign(data, { type: "share", share: { kind, id: x.id, ownerId: x.userId, ownerName: S.users.get(x.userId)?.name || x.userName } }); }
      else if (d.type && d.type !== "text") { const media = cleanMedia(d.media); if (!media || !["image", "video", "audio"].includes(d.type)) fail("That file couldn't be attached."); Object.assign(data, { type: d.type, media }); }
      else if (!data.text) fail("Write a message first.");
      if (d.replyTo) { const q = await messages.get(String(d.replyTo), r.id); if (q) data.replyTo = quote(q); }
      try { return { message: await rooms.post(io, r, data).then(m => { pushMessage(r, m); return m; }) }; }
      catch (e) { // the same message sent again after a lost connection: answer with the stored one
        if (e.code === 11000 && clientId) { const m = await messages.byClientId(me, clientId); if (m) { rooms.setLast(r, await messages.latest(r.id)); return { message: m }; } }
        throw e;
      }
    });
    function pushMessage(r, m) {
      const body = notify.preview(m), who = socket.user.name;
      notify.push(r.members.filter(u => u !== me && !notify.isVisible(u)), u => ({ kind: "message", ...(rooms.isPrivate(r, u) ? { title: "Hush", body: "New message" } : { title: r.direct ? who : r.name || "Group", body: r.direct ? body : `${who}: ${body}` }), tag: `room-${r.id}`, roomId: r.id, badge: roomsOf(u).reduce((n, x) => n + (x.unread[u] || 0), 0) }));
    }
    on("edit", async ({ roomId, id, text }) => {
      const r = roomOf(roomId), m = await messages.get(id, r.id), t = String(text || "").trim().slice(0, 4000);
      if (!m || m.userId !== me || m.type !== "text") fail("You can only edit your own text messages.");
      if (!t) fail("A message can't be empty.");
      if (Date.now() - m.ts > EDIT_MS) fail("Messages can be edited for 5 minutes after sending.");
      await messages.update(m, { text: t, editedAt: new Date().toISOString() }); await messages.updateQuotes(r.id, m.id, quote(m));
      if (r.last?.id === m.id) { rooms.setLast(r, m); touch("rooms", r); }
      tell(r, "msg:edit", { roomId: r.id, id: m.id, text: m.text, editedAt: m.editedAt });
    });
    on("delete", async ({ roomId, ids }) => {
      const r = roomOf(roomId), gone = await messages.removeOwn(r.id, me, (Array.isArray(ids) ? ids : []).slice(0, 100).map(String));
      if (!gone.length) fail("You can only delete your own messages.");
      for (const m of gone) { await messages.updateQuotes(r.id, m.id, { id: m.id, userId: m.userId, userName: m.userName, type: "deleted", text: "" }); if (m.media) storage.releaseFiles(me, m.media); }
      if (gone.some(m => m.id === r.last?.id)) { rooms.setLast(r, await messages.latest(r.id)); touch("rooms", r); }
      tell(r, "msg:del", { roomId: r.id, ids: gone.map(m => m.id), last: r.last });
    });
    on("react", async ({ roomId, id, emoji }) => {
      const r = roomOf(roomId), m = await messages.get(id, r.id), e = String(emoji || "");
      if (!m) fail("That message was deleted."); if (!e || e.length > 16 || !/\p{Extended_Pictographic}/u.test(e)) fail("Choose an emoji.");
      const had = (m.reactions || []).find(x => x.userId === me), next = (m.reactions || []).filter(x => x.userId !== me);
      if (had?.emoji !== e) next.push({ userId: me, emoji: e });
      await messages.update(m, { reactions: next }); tell(r, "msg:react", { roomId: r.id, id: m.id, reactions: next });
    });
    // Shared by everyone in the chat, private or group. Photos look like "image:<url>|<dim 0-80>".
    on("background", ({ roomId, value }) => {
      const r = roomOf(roomId), v = value ? String(value) : null; let photo = null;
      if (v?.startsWith("image:")) { const m = v.slice(6).match(/^(.+?)(?:\|(\d{1,2}))?$/); if (!m || !ownMedia(m[1]) || Number(m[2] || 0) > 80) fail("That background isn't supported."); photo = m[1]; }
      else if (v && !/^pattern:[a-z]{2,20}$/.test(v) && !/^color:#[0-9a-f]{6}$/i.test(v)) fail("That background isn't supported.");
      r.background = v; if (photo) r.photos = [photo, ...(r.photos || []).filter(x => x !== photo)].slice(0, 12);
      touch("rooms", r); tell(r, "background", { roomId: r.id, value: v, photos: r.photos || [], by: me, byName: socket.user.name });
    });
    on("background:remove", ({ roomId, url }) => {
      const r = roomOf(roomId); r.photos = (r.photos || []).filter(x => x !== url); if (r.background?.startsWith("image:" + url)) r.background = null;
      touch("rooms", r); tell(r, "background", { roomId: r.id, value: r.background, photos: r.photos, by: me, byName: socket.user.name });
    });
    calls.attach(io, socket); party.attach(io, socket, on);

    socket.on("disconnect", () => {
      look(null); notify.setVisible(me, socket.id, false);
      const left = (rooms.online.get(me) || 1) - 1;
      if (left > 0) rooms.online.set(me, left); else { rooms.online.delete(me); setTimeout(() => { if (!rooms.isOnline(me)) friendsOnline(me, false); }, 4000).unref(); }
    });
  });
  return io;
}
module.exports = { start, ownMedia, cleanMedia };
