const express = require("express"), path = require("path");
const { Binary } = require("mongodb");
const { col } = require("./db");
const { S, put, touch, remove, userByName, followingOf, followersOf, notesOf, roomsOf, subsOf } = require("./state");
const A = require("./auth"), soc = require("./social"), rooms = require("./rooms"), messages = require("./messages"), notify = require("./notify"), invites = require("./invites"), music = require("./music"), calls = require("./calls"), storage = require("./storage"), uploads = require("./uploads");
const safe = require("./safe"), party = require("./party"), youtube = require("./youtube");
const { optimizeAvatar, makeAvatarThumb } = require("./media");
const { cleanMedia, ownMedia } = require("./realtime");
const DAY = 864e5;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const h = fn => async (req, res, next) => { try { const out = await fn(req, res); if (!res.headersSent) res.json(out || { ok: true }); } catch (e) { next(e); } };
const str = (v, n) => String(v ?? "").trim().slice(0, n);

module.exports = function routes(io) {
  const r = express.Router();
  const json = express.json({ limit: "300kb" });
  r.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  const tell = (room, me) => room.members.forEach(u => io.to(`u:${u}`).emit("room", rooms.view(room, u)));

  // ---- Accounts
  const tries = A.limiter(10, 10 * 60e3), signups = A.limiter(150, 60 * 60e3);
  r.get("/invite/:code", h(async req => { if (!signups("peek" + req.ip)) throw bad("Too many tries. Wait a while and try again.", 429); const i = await invites.find(req.params.code); if (!i) throw bad("This invitation was already used or has expired.", 404); return { kind: i.kind, email: i.email }; }));
  r.post("/auth/register", json, h(async req => {
    if (!signups(req.ip)) throw bad("Too many tries. Wait a while and try again.", 429);
    const username = str(req.body?.username, 40).toLowerCase(), password = String(req.body?.password || ""), code = str(req.body?.inviteCode, 100);
    if (!/^[a-z0-9_.]{3,30}$/.test(username)) throw bad("Usernames are 3 to 30 letters, numbers, dots or underscores.");
    if (password.length < 8 || password.length > 200) throw bad("Use a password of at least 8 characters.");
    if (username.endsWith(".secret")) throw bad("Usernames can't end in .secret.");
    if (userByName(username)) throw bad("That username is taken.", 409);
    const pass = await A.hashPassword(password), uid = A.id("usr_");
    const inv = await invites.claim(code, uid);
    if (!inv) throw bad("This invitation was already used or has expired.", 403);
    if (userByName(username)) { await invites.release(code); throw bad("That username is taken.", 409); }
    const user = put("users", { id: uid, username, name: str(req.body?.name, 60) || username, bio: "", avatarUrl: null, email: inv.email || null, ...pass, active: true, tokenVersion: 0, canInvite: inv.kind === "admin", createdAt: new Date().toISOString() });
    // Nobody is followed automatically and nobody is told: people find each other by searching.
    return { token: A.sign(user), user: soc.meForClient(user) };
  }));
  r.post("/auth/login", json, h(async req => {
    const name = str(req.body?.username, 40).toLowerCase();
    if (!tries(`${req.ip}|${name}`)) throw bad("Too many tries. Wait 10 minutes and try again.", 429);
    const u = userByName(name);
    if (!(await A.checkPassword(String(req.body?.password || ""), u)) || u.active === false) throw bad("That username or password isn't right.", 401);
    return { token: A.sign(u), user: soc.meForClient(u) };
  }));

  // Profile photos are loaded by <img>, which can't send a sign-in header.
  r.use(A.requireUser);
  r.get("/me", h(req => ({ user: soc.meForClient(req.user) })));
  r.patch("/me", json, h(req => {
    const b = req.body || {}, u = req.user;
    if (b.name !== undefined) u.name = str(b.name, 60) || u.name;
    if (b.bio !== undefined) u.bio = str(b.bio, 280);
    if (b.avatarUrl === null) u.avatarUrl = null;
    if (b.settings) { const s = { ...(u.settings || {}) }; for (const k of ["readReceipts", "showOnline", "privateAlerts"]) if (typeof b.settings[k] === "boolean") s[k] = b.settings[k]; u.settings = s; }
    if (b.visibility) {
      if (b.visibility.mode === "only") { const ids = [...new Set((b.visibility.ids || []).map(String))].filter(i => i !== u.id && S.users.has(i)).slice(0, 1000); if (!ids.length) throw bad("Choose at least one person who can see your account."); u.visibility = { mode: "only", ids }; }
      else u.visibility = { mode: "everyone", ids: [] };
    }
    touch("users", u);
    for (const x of roomsOf(u.id)) tell(x);
    return { user: soc.meForClient(u) };
  }));
  r.post("/me/password", json, h(async req => {
    if (!tries("pw" + req.user.id)) throw bad("Too many tries. Wait 10 minutes and try again.", 429);
    const next = String(req.body?.next || "");
    if (!(await A.checkPassword(String(req.body?.current || ""), req.user))) throw bad("Your current password isn't right.", 403);
    if (next.length < 8 || next.length > 200) throw bad("Use a password of at least 8 characters.");
    Object.assign(req.user, await A.hashPassword(next), { tokenVersion: (req.user.tokenVersion || 0) + 1 }); touch("users", req.user);
    io.in(`u:${req.user.id}`).disconnectSockets(true); // every other device has to sign in again
    return { token: A.sign(req.user), user: soc.meForClient(req.user) };
  }));
  r.post("/me/avatar", express.raw({ type: "image/*", limit: "12mb" }), h(async req => {
    const o = Buffer.isBuffer(req.body) && req.body.length ? await optimizeAvatar(req.body) : null;
    if (!o) throw bad("That photo couldn't be read. Try a different one.");
    const at = Date.now();
    await col("avatars").replaceOne({ _id: req.user.id }, { _id: req.user.id, mime: o.mime, data: new Binary(o.main), thumb: new Binary(o.thumb), updatedAt: at }, { upsert: true });
    req.user.avatarUrl = `/avatars/${req.user.id}?v=${at}`; touch("users", req.user); for (const x of roomsOf(req.user.id)) tell(x);
    return { user: soc.meForClient(req.user) };
  }));

  // ---- Invitations (the only admin power)
  r.get("/admin/storage", h(async req => { if (!req.user.canInvite) throw bad("Only the Hush admin can see this.", 403); return require("./space").report(); }));
  r.post("/admin/claim", json, h(async req => { if (!tries("claim" + req.user.id)) throw bad("Too many tries.", 429); if (!(await invites.claim(str(req.body?.token, 100), req.user.id, "admin"))) throw bad("This admin link was already used or has expired.", 403); req.user.canInvite = true; touch("users", req.user); return { user: soc.meForClient(req.user) }; }));
  const mailLimit = A.limiter(60, DAY);
  const inviteView = i => { const u = i.usedBy && S.users.get(i.usedBy); return { id: i._id, email: i.email, createdAt: i.createdAt, expiresAt: i.expiresAt, emailed: Boolean(i.emailedAt), status: i.usedBy ? "joined" : i.expiresAt && i.expiresAt < new Date() ? "expired" : "waiting", user: u ? soc.person(u) : null }; };
  r.get("/invites", A.requireInviter, h(async () => ({ mailReady: invites.mailReady(), invites: (await col("invites").find({ kind: "invite" }).sort({ createdAt: -1 }).limit(200).toArray()).map(inviteView) })));
  r.post("/invites", A.requireInviter, json, h(async req => {
    const email = str(req.body?.email, 200).toLowerCase();
    if (email && !invites.validEmail(email)) throw bad("That email address doesn't look right.");
    if (email && !invites.mailReady()) throw bad("Email isn't set up on the server yet. You can still create a link to share.", 503);
    if (email && !mailLimit(req.user.id)) throw bad("That's 60 invitations today. Send more tomorrow.", 429);
    const { code, doc } = await invites.create({ email: email || null, by: req.user.id });
    if (email) try { await invites.emailInvite(email, code, req.user.name); } catch (e) { await col("invites").deleteOne({ _id: doc.id }); console.error("[mail]", e.message); throw bad(e.code === "EAUTH" ? "Gmail refused the sign-in. Check SMTP_USER and the app password on the server." : "The email couldn't be sent. Check the address and try again.", 502); }
    return { code, url: `${require("./config").publicUrl}/?invite=${code}`, invite: inviteView({ ...doc, emailedAt: email ? new Date() : null }) };
  }));
  r.delete("/invites/:id", A.requireInviter, h(async req => { await col("invites").deleteOne({ _id: req.params.id, kind: "invite", usedBy: null }); }));

  // ---- People
  const visibleUser = (me, id) => { const u = soc.active(id); if (!u || !soc.canSeeAccount(me, u)) throw bad("This account isn't available.", 404); return u; };
  const seen = (me, ids) => [...ids].map(soc.active).filter(u => u && u.id !== me && soc.canSeeAccount(me, u));
  r.get("/people/search", h(req => { const q = str(req.query.q, 60).toLowerCase(); if (!q) return { users: [] }; const out = []; for (const u of S.users.values()) { if (u.id !== req.user.id && u.active !== false && (u.username.includes(q) || u.name.toLowerCase().includes(q)) && soc.canSeeAccount(req.user.id, u)) out.push(soc.withFlags(req.user.id, u)); if (out.length >= 30) break; } return { users: out }; }));
  // Follow requests waiting for your answer. Nobody else is suggested: you find people by searching.
  r.get("/people/suggested", h(req => { const me = req.user.id, mine = followingOf(me); return { users: seen(me, [...followersOf(me)].filter(x => !mine.has(x))).slice(0, 50).map(u => soc.withFlags(me, u)) }; }));
  // People you follow who follow you back: for the "only share with" list, mentions, and adding to groups.
  r.get("/people/friends", h(req => ({ users: [...soc.friendIds(req.user.id)].map(soc.active).filter(Boolean).map(u => soc.withFlags(req.user.id, u)).sort((a, b) => a.name.localeCompare(b.name)) })));
  r.get("/people/:id", h(req => {
    const me = req.user.id, u = visibleUser(me, req.params.id), dm = rooms.findDm(me, u.id);
    return { user: { ...soc.withFlags(me, u), bio: u.bio || "", isMe: u.id === me }, followers: soc.friendIds(u.id).size, following: soc.friendIds(u.id).size, score: u.id !== me && dm ? dm.score || 0 : 0, postsHidden: u.id !== me && !soc.connected(me, u.id), posts: [...S.posts.values()].filter(p => p.userId === u.id && soc.canViewItem(me, p)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100).map(p => soc.post(p, me)) };
  }));
  r.get("/connections", h(req => { const me = req.user.id, f = s => seen(me, s).map(u => soc.withFlags(me, u)); return { followers: f(soc.friendIds(me)), following: f(followingOf(me)) }; }));
  // Their chat opens or closes for writing, and the feed changes.
  const pairChanged = (a, b) => { const x = rooms.findDm(a, b); if (x) tell(x); for (const u of [a, b]) io.to(`u:${u}`).emit("feed", { kind: "people" }); };
  // A follow is a request until the other person accepts. Stored as one direction (waiting) or both (connected).
  // noAuto: people you rejected or removed. They can ask again, but it sits in the list without an alert.
  const link = (a, b) => put("follows", { id: `${a}>${b}`, a, b, createdAt: new Date().toISOString() }), unlink = (a, b) => { remove("follows", `${a}>${b}`); for (const n of notesOf(b)) if (n.tag === `follow-${a}` && n.request) remove("notifications", n.id); };
  const part = (a, b) => { unlink(a, b); unlink(b, a); safe.unshare(a, b); setImmediate(party.recheck); pairChanged(a, b); };
  r.post("/people/:id/follow", h(req => {
    const me = req.user.id, u = visibleUser(me, req.params.id); if (u.id === me) throw bad("That's you.");
    if (!soc.isFollowing(me, u.id)) {
      const accepting = soc.isFollowing(u.id, me); link(me, u.id); if (req.user.noAuto?.includes(u.id)) { req.user.noAuto = req.user.noAuto.filter(x => x !== u.id); touch("users", req.user); }
      for (const n of notesOf(me)) if (n.tag === `follow-${u.id}` && n.request) { n.request = false; n.read = true; n.body = `You and ${u.name} are connected`; touch("notifications", n); }
      if (accepting) notify.activity([u.id], { kind: "follow", title: "Request accepted", body: `${req.user.name} accepted your follow request`, tag: `follow-${me}`, actorId: me, request: false });
      else if (!u.noAuto?.includes(me)) notify.activity([u.id], { kind: "follow", title: "Follow request", body: `${req.user.name} wants to follow you`, tag: `follow-${me}`, actorId: me, request: true });
      pairChanged(me, u.id);
    }
    return { user: soc.withFlags(me, u) };
  }));
  r.delete("/people/:id/follow", h(req => { const me = req.user.id, id = req.params.id; if (soc.connected(me, id)) part(me, id); else { unlink(me, id); pairChanged(me, id); } const u = S.users.get(id); return { user: u ? soc.withFlags(me, u) : null }; }));
  r.delete("/followers/:id", h(req => { const me = req.user, id = req.params.id, u = S.users.get(id); if (u && !me.noAuto?.includes(id)) { me.noAuto = [...(me.noAuto || []), id].slice(-1000); touch("users", me); } part(me.id, id); return { user: u ? soc.withFlags(me.id, u) : null }; }));

  // ---- Chats
  const myRoom = req => { const x = S.rooms.get(req.params.id); if (!rooms.member(x, req.user.id)) throw bad("Chat not found.", 404); return x; };
  r.get("/rooms", h(req => ({ rooms: rooms.listFor(req.user.id) })));
  r.get("/rooms/:id/messages", h(async req => { const x = myRoom(req); const p = await messages.page(x.id, { before: Number(req.query.before) || Infinity, since: x.cleared?.[req.user.id] || 0 }); return { ...p, messages: p.messages.map(({ clientId, ...m }) => (m.userId === req.user.id ? { ...m, clientId } : m)), room: rooms.view(x, req.user.id) }; }));
  r.post("/dm/:userId", h(req => { const me = req.user.id, had = rooms.findDm(me, req.params.userId), u = soc.active(req.params.userId); if (!u || u.id === me || (!had && !soc.canSeeAccount(me, u))) throw bad("This account isn't available.", 404); if (!had && !soc.connected(me, u.id)) throw bad("Follow each other first, then you can message.", 403); const x = had || rooms.dm(me, u.id); if (x.hidden?.[me]) { delete x.hidden[me]; touch("rooms", x); } return { room: rooms.view(x, me) }; }));
  const addable = (me, ids) => { const f = soc.friendIds(me); return [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(i => f.has(i) && soc.active(i)); };
  r.post("/rooms", json, h(req => { const ids = addable(req.user.id, req.body?.ids).slice(0, 49); if (!ids.length) throw bad("Choose at least one person."); const x = rooms.makeRoom({ name: str(req.body?.name, 60) || "New group", members: [req.user.id, ...ids], ownerId: req.user.id }); tell(x); return { room: rooms.view(x, req.user.id) }; }));
  const setMembers = (x, members) => { remove("rooms", x.id); x.members = members; put("rooms", x); };
  r.post("/rooms/:id/members", json, h(req => { const x = myRoom(req); if (x.direct) throw bad("Start a group to add more people."); const add = addable(req.user.id, req.body?.ids).filter(i => !x.members.includes(i)); if (x.members.length + add.length > 50) throw bad("Groups can have up to 50 people."); setMembers(x, [...x.members, ...add]); tell(x); return { room: rooms.view(x, req.user.id) }; }));
  r.post("/rooms/:id/private", json, h(req => { const x = myRoom(req), me = req.user.id; x.private = { ...x.private, [me]: Boolean(req.body?.on) }; if (!x.private[me]) delete x.private[me]; touch("rooms", x); const v = rooms.view(x, me); io.to(`u:${me}`).emit("room", v); return { room: v }; }));
  r.patch("/rooms/:id", json, h(req => { const x = myRoom(req); if (x.direct) throw bad("This chat can't be renamed."); x.name = str(req.body?.name, 60) || x.name; touch("rooms", x); tell(x); return { room: rooms.view(x, req.user.id) }; }));
  // Direct chat: clears it for you only. Group: you leave it.
  r.delete("/rooms/:id", h(req => {
    const x = myRoom(req), me = req.user.id;
    if (x.direct) { x.cleared = { ...x.cleared, [me]: Math.max(x.last?.ts || 0, Date.now()) }; x.hidden = { ...x.hidden, [me]: true }; x.unread[me] = 0; touch("rooms", x); }
    else { const left = x.members.filter(u => u !== me); if (left.length) { setMembers(x, left); if (x.ownerId === me) x.ownerId = left[0]; tell(x); } else remove("rooms", x.id); }
    io.to(`u:${me}`).emit("room:gone", { roomId: x.id });
  }));
  r.get("/ice", h(req => ({ ice: calls.iceServers(req.user.id) })));
  // ---- Music and streaming rooms (everything live goes through the socket; only files and searches come here)
  const finds = A.limiter(20, 10 * 60e3);
  r.post("/youtube/search", json, h(req => { const q = str(req.body?.q, 100); if (q && !finds("yt" + req.user.id)) throw bad("That's a lot of searches. Wait a few minutes.", 429); return youtube.search(q, req.body?.kind === "music" ? "music" : "stream"); }));
  r.post("/rooms-share/:id", json, h(req => party.ticket(req.user.id, req.params.id)));
  r.post("/rooms-files/:id", json, h(req => party.begin(req.user.id, req.params.id, req.body || {})));
  r.put("/rooms-files/:up", h(req => party.piece(req, req.user.id, req.params.up)));
  r.delete("/rooms-files/:up", h(req => { party.stop(req.user.id, req.params.up); }));
  // ---- The secret safe (the name travels in the body, so it never lands in a server log)
  r.post("/safe/open", json, h(req => safe.open(req.user.id, req.body?.name)));
  r.post("/safe", h(req => safe.add(req, req.user.id)));
  r.put("/safe/shared", json, h(req => safe.share(req.user, req.body?.ids)));
  r.get("/safe/:id", h((req, res) => safe.send(req, res)));
  r.delete("/safe/:id", h(req => safe.drop(req.user.id, req.params.id)));
  r.post("/upload", h(req => uploads.receive(req, req.user.id)));

  // ---- Posts and stories
  const MAX_VIDEO = 60;
  // The app sends the same id when it tries again, so a shaky connection or a double tap never shares twice.
  const shareId = v => (/^[\w-]{8,64}$/.test(String(v || "")) ? String(v) : null), sameShare = (all, me, v) => { const k = shareId(v); return k && [...all.values()].find(x => x.clientId === k && x.userId === me); };
  const isVideo = m => Boolean(m?.mime?.startsWith("video/"));
  const readMedia = b => { if (!b) return null; const m = cleanMedia(b); if (!m || !/^(image|video)\//.test(m.mime)) throw bad("Add a photo or a video."); if (isVideo(m) && m.duration > MAX_VIDEO + 1) throw bad(`Videos can be up to ${MAX_VIDEO} seconds.`); return m; };
  const readAudience = (me, raw) => { if (raw == null) return null; const f = soc.friendIds(me), ids = [...new Set((Array.isArray(raw) ? raw : []).map(String))].filter(i => f.has(i)).slice(0, 500); if (!ids.length) throw bad("Choose at least one person who can see this."); return ids; };
  const readMentions = (me, raw, text) => { const f = soc.friendIds(me), ids = new Set((Array.isArray(raw) ? raw : []).map(String).filter(i => f.has(i))); for (const m of text.matchAll(/(^|[^\w@])@([a-z0-9_.]{3,30})/gi)) { const u = userByName(m[2].replace(/\.+$/, "")); if (u && f.has(u.id)) ids.add(u.id); } ids.delete(me); return [...ids].slice(0, 20); };
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const readOverlays = l => (Array.isArray(l) ? l : []).slice(0, 12).map((o, i) => ({ id: `t${i}`, text: str(o?.text, 200), color: /^#[0-9a-f]{6}$/i.test(o?.color) ? o.color : "#ffffff", style: o?.style === "box" ? "box" : "plain", x: num(o?.x, 0, 1, .5), y: num(o?.y, 0, 1, .5), scale: num(o?.scale, .4, 4, 1) })).filter(o => o.text);
  function readMusic(m) {
    if (!m) return null; const own = cleanMedia({ url: m.previewUrl, mime: "audio/" }); let u; if (own) u = { href: own.url }; else { try { u = new URL(String(m.previewUrl)); } catch (_) { return null; } if (u.protocol !== "https:" || !music.allowedAudioHost(u.hostname)) return null; }
    const dur = Math.round(num(m.durationSec, 5, 3600, 30)), start = Math.round(num(m.startSec, 0, Math.max(0, dur - 5), 0));
    return { trackId: str(m.trackId, 40), source: own ? "own" : "catalogue", title: str(m.title, 120) || "Unknown song", artist: str(m.artist, 120), artworkUrl: /^https:\/\//.test(m.artworkUrl) ? str(m.artworkUrl, 500) : null, previewUrl: u.href.slice(0, 500), durationSec: dur, genre: m.genre ? str(m.genre, 40) : null, startSec: start, endSec: Math.round(num(m.endSec, start + 5, Math.min(dur, start + 90), Math.min(dur, start + 30))) };
  }
  const mention = (me, item, isStory) => item.mentions.length && notify.activity(item.mentions.filter(u => soc.canViewItem(u, item)), { kind: isStory ? "story_mention" : "post_mention", title: "You were mentioned", body: `${me.name} mentioned you in ${isStory ? "a story" : "a post"}`, tag: `mention-${item.id}`, actorId: me.id, ...(isStory ? { storyId: item.id } : { postId: item.id }) });
  const fileInUse = url => url && ([...S.posts.values()].some(p => p.media?.url === url) || [...S.stories.values()].some(s => s.media?.url === url) || [...S.posts.values(), ...S.stories.values()].some(x => x.music?.previewUrl === url));
  const freeSong = x => { if (x.music?.source === "own") freeMedia(x.userId, { url: x.music.previewUrl }); };
  const freeMedia = (owner, m) => { if (m && !fileInUse(m.url)) storage.releaseFiles(owner, m); };
  const seePost = req => { const p = S.posts.get(req.params.id); if (!p || !soc.canViewItem(req.user.id, p)) throw bad("This post isn't available.", 404); return p; };
  const ownPost = req => { const p = S.posts.get(req.params.id); if (!p || p.userId !== req.user.id) throw bad("You can only change your own posts.", 403); return p; };
  r.get("/posts", h(req => ({ posts: [...S.posts.values()].filter(p => soc.canViewItem(req.user.id, p)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60).map(p => soc.post(p, req.user.id)) })));
  r.get("/posts/:id", h(req => ({ post: soc.post(seePost(req), req.user.id) })));
  r.post("/posts", json, h(req => {
    const b = req.body || {}, me = req.user, text = str(b.text, 2000), media = readMedia(b.media); if (!text && !media) throw bad("Write something or add a photo.");
    const again = sameShare(S.posts, me.id, b.clientId); if (again) return { post: soc.post(again, me.id) };
    const p = put("posts", { clientId: shareId(b.clientId), id: A.id("post_"), userId: me.id, userName: me.name, text, media, audience: readAudience(me.id, b.audience), music: readMusic(b.music), overlays: readOverlays(b.overlays), mentions: readMentions(me.id, b.mentions, text), likes: [], comments: [], createdAt: new Date().toISOString() });
    mention(me, p, false); for (const u of followersOf(me.id)) if (soc.canViewItem(u, p)) io.to(`u:${u}`).emit("feed", { kind: "post" });
    return { post: soc.post(p, me.id) };
  }));
  r.patch("/posts/:id", json, h(req => { const p = ownPost(req), b = req.body || {}; if (b.text !== undefined) { const t = str(b.text, 2000); if (!t && !p.media) throw bad("Write something first."); p.text = t; } if (b.audience !== undefined) p.audience = readAudience(req.user.id, b.audience); p.editedAt = new Date().toISOString(); touch("posts", p); return { post: soc.post(p, req.user.id) }; }));
  r.delete("/posts/:id", h(req => { const p = ownPost(req); remove("posts", p.id); freeMedia(p.userId, p.media); freeSong(p); }));
  r.post("/posts/:id/like", json, h(req => { const p = seePost(req), me = req.user.id, had = (p.likes ||= []).includes(me), want = typeof req.body?.liked === "boolean" ? req.body.liked : !had; if (want !== had) { p.likes = want ? [...p.likes, me] : p.likes.filter(u => u !== me); touch("posts", p); if (want && p.userId !== me) notify.activity([p.userId], { kind: "post_like", title: "New like", body: `${req.user.name} liked your post`, tag: `like-${p.id}-${me}`, actorId: me, postId: p.id }); } return { post: soc.post(p, me) }; }));
  const comment = (p, id) => (p.comments || []).find(c => c.id === id);
  r.post("/posts/:id/comments", json, h(req => {
    const p = seePost(req), me = req.user, text = str(req.body?.text, 500); if (!text) throw bad("Write a comment first.");
    const to = req.body?.parentId ? comment(p, String(req.body.parentId)) : null; if (req.body?.parentId && !to) throw bad("That comment was deleted.", 404);
    (p.comments ||= []).push({ id: A.id("cmt_"), userId: me.id, userName: me.name, text, parentId: to ? to.parentId || to.id : null, likes: [], createdAt: new Date().toISOString() }); if (p.comments.length > 2000) p.comments.shift(); touch("posts", p);
    const told = new Set([me.id]), tell1 = (u, title, body) => { if (told.has(u)) return; told.add(u); notify.activity([u], { kind: "post_comment", title, body, tag: `comment-${p.id}-${me.id}`, actorId: me.id, postId: p.id }); };
    if (to && soc.canViewItem(to.userId, p)) tell1(to.userId, "New reply", `${me.name} replied: ${text.slice(0, 100)}`); tell1(p.userId, "New comment", `${me.name}: ${text.slice(0, 100)}`);
    for (const u of readMentions(me.id, null, text)) if (soc.canViewItem(u, p)) tell1(u, "You were mentioned", `${me.name} mentioned you in a comment`);
    return { post: soc.post(p, me.id) };
  }));
  r.post("/posts/:id/comments/:cid/like", json, h(req => { const p = seePost(req), me = req.user.id, c = comment(p, req.params.cid); if (!c) throw bad("That comment was deleted.", 404); const had = (c.likes ||= []).includes(me), want = Boolean(req.body?.liked); if (want !== had) { c.likes = want ? [...c.likes, me] : c.likes.filter(u => u !== me); touch("posts", p); if (want && c.userId !== me && soc.canViewItem(c.userId, p)) notify.activity([c.userId], { kind: "comment_like", title: "New like", body: `${req.user.name} liked your comment`, tag: `clike-${c.id}-${me}`, actorId: me, postId: p.id }); } return { post: soc.post(p, me) }; }));
  r.delete("/posts/:id/comments/:cid", h(req => { const p = seePost(req), c = comment(p, req.params.cid); if (!c || (c.userId !== req.user.id && p.userId !== req.user.id)) throw bad("You can't delete this comment.", 403); p.comments = p.comments.filter(x => x !== c && x.parentId !== c.id); touch("posts", p); return { post: soc.post(p, req.user.id) }; }));
  r.get("/posts/:id/likes", h(req => { const p = seePost(req); return { users: [...(p.likes || [])].reverse().map(soc.active).filter(Boolean).map(u => soc.withFlags(req.user.id, u)) }; }));
  r.post("/posts/:id/save", json, h(req => { const p = seePost(req), u = req.user, l = (u.saved || []).filter(x => x !== p.id); u.saved = req.body?.saved ? [p.id, ...l].slice(0, 2000) : l; touch("users", u); return { post: soc.post(p, u.id) }; }));
  r.get("/saved", h(req => ({ posts: (req.user.saved || []).map(i => S.posts.get(i)).filter(p => p && soc.canViewItem(req.user.id, p)).slice(0, 200).map(p => soc.post(p, req.user.id)) })));

  const sweep = () => { for (const s of [...S.stories.values()]) if (s.expiresAt <= Date.now()) { remove("stories", s.id); freeMedia(s.mediaOwnerId || s.userId, s.media); freeSong(s); } };
  setInterval(sweep, 10 * 60e3).unref(); sweep();
  const seeStory = req => { const s = S.stories.get(req.params.id); if (!s || s.expiresAt <= Date.now() || !soc.canViewItem(req.user.id, s)) throw bad("This story is no longer available.", 404); return s; };
  r.get("/stories", h(req => ({ stories: [...S.stories.values()].filter(s => s.expiresAt > Date.now() && soc.canViewItem(req.user.id, s)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(s => soc.story(s, req.user.id)) })));
  r.post("/stories", json, h(req => {
    const b = req.body || {}, me = req.user, text = str(b.text, 500), media = readMedia(b.media); if (!media) throw bad("Add a photo or a video.");
    const again = sameShare(S.stories, me.id, b.clientId); if (again) return { story: soc.story(again, me.id) };
    const s = put("stories", { clientId: shareId(b.clientId), id: A.id("story_"), userId: me.id, userName: me.name, text, media, audience: readAudience(me.id, b.audience), duration: isVideo(media) ? media.duration : num(b.duration, 3, 60, 6), music: readMusic(b.music), overlays: readOverlays(b.overlays), mentions: readMentions(me.id, b.mentions, text), viewers: [], createdAt: new Date().toISOString(), expiresAt: Date.now() + DAY });
    mention(me, s, true); for (const u of followersOf(me.id)) if (soc.canViewItem(u, s)) io.to(`u:${u}`).emit("feed", { kind: "story" });
    return { story: soc.story(s, me.id) };
  }));
  r.get("/stories/:id", h(req => ({ story: soc.story(seeStory(req), req.user.id) })));
  r.post("/stories/:id/like", json, h(req => { const s = seeStory(req), me = req.user.id, had = (s.likes ||= []).includes(me), want = Boolean(req.body?.liked); if (want !== had && s.userId !== me) { s.likes = want ? [...s.likes, me] : s.likes.filter(u => u !== me); touch("stories", s); if (want) notify.activity([s.userId], { kind: "story_like", title: "New like", body: `${req.user.name} liked your story`, tag: `slike-${s.id}-${me}`, actorId: me, storyId: s.id }); } return { story: soc.story(s, me) }; }));
  r.post("/stories/:id/view", h(req => { const s = seeStory(req), me = req.user.id; if (s.userId !== me && !(s.viewers ||= []).includes(me)) { s.viewers.push(me); s.viewTimes = { ...s.viewTimes, [me]: new Date().toISOString() }; touch("stories", s); } }));
  r.get("/stories/:id/viewers", h(req => { const s = seeStory(req); if (s.userId !== req.user.id) throw bad("Only the owner can see this.", 403); return { viewers: soc.viewers(s) }; }));
  r.delete("/stories/:id", h(req => { const s = S.stories.get(req.params.id); if (!s || s.userId !== req.user.id) throw bad("You can only delete your own stories.", 403); remove("stories", s.id); freeMedia(s.mediaOwnerId || s.userId, s.media); freeSong(s); }));
  r.post("/stories/:id/reshare", h(req => { const o = seeStory(req), me = req.user; if (!soc.story(o, me.id).canReshare) throw bad("You can't add this story.", 403); const s = put("stories", { id: A.id("story_"), userId: me.id, userName: me.name, text: o.text, media: { ...o.media }, mediaOwnerId: o.mediaOwnerId || o.userId, audience: null, duration: o.duration, music: o.music, overlays: o.overlays || [], mentions: [o.userId], sharedFrom: { storyId: o.id, userId: o.userId, userName: o.userName }, viewers: [], createdAt: new Date().toISOString(), expiresAt: Date.now() + DAY }); return { story: soc.story(s, me.id) }; }));

  // ---- Music, activity, push
  const musicDown = () => bad("Music isn't available right now. Try again in a moment.", 502);
  r.get("/music/search", h(async req => { try { return { tracks: await music.searchTracks(str(req.query.q, 100), 120) }; } catch (_) { throw musicDown(); } }));
  r.get("/music/browse", h(async req => { try { const g = str(req.query.genre, 40); return { genres: music.GENRES, tracks: g ? await music.trendingTracks({ genre: g, limit: 120 }) : await music.suggestTracks({ posts: [...S.posts.values()], stories: [...S.stories.values()] }, req.user.id, followingOf(req.user.id), 120) }; } catch (_) { throw musicDown(); } }));
  const noteView = n => { const a = n.actorId && S.users.get(n.actorId); return { ...n, actor: a ? (n.request ? soc.withFlags(n.userId, a) : soc.person(a)) : null }; };
  r.get("/activity", h(req => { const l = notesOf(req.user.id).filter(n => n.kind !== "message").sort((a, b) => b.createdAt.localeCompare(a.createdAt)); return { items: l.slice(0, 100).map(noteView), unread: l.filter(n => !n.read).length }; }));
  r.post("/activity/read", h(req => { for (const n of notesOf(req.user.id)) if (!n.read) { n.read = true; touch("notifications", n); } }));
  r.delete("/activity", h(req => { for (const n of notesOf(req.user.id)) remove("notifications", n.id); }));
  r.get("/push/key", h(() => ({ key: notify.key() })));
  r.post("/push", json, h(req => {
    const { endpoint, keys } = req.body || {}; let u; try { u = new URL(endpoint); } catch (_) { throw bad("Notifications couldn't be turned on."); }
    // Only real browser push services, so the server can't be pointed at other addresses.
    if (u.protocol !== "https:" || !/(^|\.)(googleapis\.com|mozilla\.com|mozaws\.net|apple\.com|windows\.com)$/.test(u.hostname) || !keys?.p256dh || !keys?.auth) throw bad("This browser's notifications aren't supported.");
    const id = require("crypto").createHash("sha256").update(endpoint).digest("hex").slice(0, 32); remove("pushSubs", id);
    subsOf(req.user.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, -9).forEach(s => remove("pushSubs", s.id));
    put("pushSubs", { id, userId: req.user.id, endpoint, keys: { p256dh: String(keys.p256dh), auth: String(keys.auth) }, createdAt: new Date().toISOString() });
  }));
  r.post("/push/off", json, h(req => { const s = subsOf(req.user.id).find(x => x.endpoint === req.body?.endpoint); if (s) remove("pushSubs", s.id); }));
  r.use((req, res) => res.status(404).json({ error: "Not found." }));
  return r;
};
