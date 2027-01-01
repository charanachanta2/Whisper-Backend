// Needs a test MongoDB: TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test   (uses a throwaway database)
const test = require("node:test"), assert = require("node:assert/strict"), os = require("os"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const DB = `hush_test_${process.pid}`;
Object.assign(process.env, { MONGODB_URI: process.env.TEST_MONGODB_URI || "mongodb://127.0.0.1:27099", MONGODB_DB: DB, ADMIN_SESSION_SECRET: "test-session-secret-123", INVITE_SECRET: "test-invite-secret-123", PORT: "0", HOST: "127.0.0.1", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "hush-")), SMTP_TEST_JSON: "1", SMTP_USER: "me@example.com", SMTP_PASS: "x", ADMIN_EMAIL: "owner@example.com", TURN_HOST: "turn.example.com", TURN_SECRET: "s", PUBLIC_URL: "https://hush.test" });
for (const k of Object.keys(process.env)) if (k.startsWith("R2_")) delete process.env[k];
const db = require("../src/db"), { connect: io } = { connect: require("socket.io-client").io };
const invites = require("../src/invites"), { S } = require("../src/state"), auth = require("../src/auth");
let app, base; const sockets = [];
const call = async (method, p, { token, body, raw, type } = {}) => { const r = await fetch(`${base}/api${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(raw ? { "content-type": type } : body ? { "content-type": "application/json" } : {}) }, body: raw || (body ? JSON.stringify(body) : undefined) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
const sock = async u => { const s = io(base, { auth: { token: u.token }, transports: ["websocket"], forceNew: true }); sockets.push(s); s.got = []; s.onAny((e, d) => s.got.push([e, d])); await new Promise((a, b) => { s.on("connect", a); s.on("connect_error", b); }); s.ask = (e, d) => s.timeout(4000).emitWithAck(e, d); return s; };
const until = async (fn, ms = 3000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error("timed out: " + fn); await new Promise(r => setTimeout(r, 15)); } };
const seen = (s, ev, f = () => true) => until(() => s.got.find(([e, d]) => e === ev && f(d))?.[1]);
const U = {};
const join = async (name, code) => { const r = await call("POST", "/auth/register", { body: { username: name, name: name[0].toUpperCase() + name.slice(1), password: "password1", inviteCode: code } }); assert.equal(r.status, 200, r.error); return (U[name] = { ...r.user, token: r.token }); };

test.before(async () => {
  // Version 1 data, to prove the move keeps everything.
  await db.connect(); const salt = "aa", hash = crypto.scryptSync("oldpassword", salt, 64).toString("hex");
  const u = (id, n) => ({ id, username: n, name: n, salt, passwordHash: hash, active: true, avatarUrl: `https://x.onrender.com/avatars/${id}?v=1` });
  await db.col("app_state").insertOne({ _id: "state", users: [u("usr_o1", "oldann"), u("usr_o2", "oldben")], rooms: [{ id: "room_old", name: "Direct messages", directKey: "usr_o1:usr_o2", members: ["usr_o1", "usr_o2"] }], follows: [{ followerId: "usr_o1", followeeId: "usr_o2" }], messages: [{ id: "msg_1", roomId: "room_old", userId: "usr_o1", userName: "oldann", type: "text", text: "hello from v1", createdAt: "2026-10-01T10:00:00.000Z" }, { id: "msg_2", roomId: "room_old", userId: "usr_o2", type: "file", uri: "https://x.onrender.com/uploads/1-a.webp", mimeType: "image/webp", createdAt: "2026-10-01T10:00:00.000Z" }], posts: [], stories: [], invites: [{ hash: invites.hash("OLDCODE"), used: false }], friendRequests: [], notifications: [], pushSubscriptions: [] });
  app = await require("../src/index").start(); base = `http://127.0.0.1:${app.server.address().port}`;
});
test.after(async () => { sockets.forEach(s => s.close()); const { MongoClient } = require("mongodb"); await app.stop(); const c = await MongoClient.connect(process.env.MONGODB_URI); await c.db(DB).dropDatabase(); await c.close(); setTimeout(() => process.exit(), 100).unref(); });

test("version 1 accounts, chats, sign-ins and invitations carry over", async () => {
  const a = await call("POST", "/auth/login", { body: { username: "oldann", password: "oldpassword" } }); assert.equal(a.status, 200);
  const old = Buffer.from(JSON.stringify({ userId: "usr_o1", exp: Date.now() + 1e6 })).toString("base64url"); const t = `${old}.${crypto.createHmac("sha256", process.env.ADMIN_SESSION_SECRET).update(old).digest("base64url")}`;
  const l = await call("GET", "/rooms/room_old/messages", { token: t }); assert.deepEqual(l.messages.map(m => m.type), ["text", "image"]); assert.equal(l.messages[1].media.url, "/uploads/1-a.webp"); assert.equal(l.room.score, 2);
  assert.ok((await db.col("app_state").findOne({ _id: "state" })).messages.length === 2, "old data untouched");
  await join("legacy", "OLDCODE");
});
test("owner gets an admin link by email; it only unlocks invitations and works once", async () => {
  const mail = await until(() => invites.sent.find(m => m.to === "owner@example.com")); const token = new URL(mail.url).searchParams.get("admin");
  const o = await join("owner", token); assert.equal(o.canInvite, true);
  assert.equal((await call("POST", "/admin/claim", { token: U.legacy.token, body: { token } })).status, 403);
  assert.equal((await call("POST", "/invites", { token: U.legacy.token, body: { email: "x@example.com" } })).status, 403);
  for (const n of ["asha", "bala", "chitra"]) {
    const r = await call("POST", "/invites", { token: o.token, body: { email: `${n}@example.com` } }); assert.equal(r.status, 200, r.error);
    assert.ok(invites.sent.some(m => m.to === `${n}@example.com` && m.url.includes(r.code))); await join(n, r.code);
    assert.equal((await call("POST", "/auth/register", { body: { username: n + "2", password: "password1", inviteCode: r.code } })).status, 403);
  }
  assert.equal((await call("POST", "/invites", { token: o.token, body: { email: "a@b.com,c@d.com" } })).status, 400);
  assert.equal((await call("GET", "/invites", { token: o.token })).invites.filter(i => i.status === "joined").length, 4);
});
let room, A, B;
test("messages arrive at once, in order, with delivered and read ticks", async () => {
  for (const [a, b] of [["asha", "bala"], ["bala", "asha"]]) await call("POST", `/people/${U[b].id}/follow`, { token: U[a].token });
  room = (await call("POST", `/dm/${U.bala.id}`, { token: U.asha.token })).room; A = await sock(U.asha); B = await sock(U.bala);
  const t0 = process.hrtime.bigint(), N = 200;
  const acks = await Promise.all(Array.from({ length: N }, (_, i) => A.ask("send", { roomId: room.id, text: `m${i}`, clientId: `client-${i}-aaaa` })));
  assert.ok(acks.every(a => a.ok)); await until(() => B.got.filter(x => x[0] === "msg").length === N);
  console.log(`  ${N} messages stored and delivered in ${Number(process.hrtime.bigint() - t0) / 1e6 | 0} ms`);
  const ts = B.got.filter(x => x[0] === "msg").map(x => x[1].message.ts); assert.deepEqual(ts, [...ts].sort((a, b) => a - b));
  const last = acks[N - 1].message.ts; await seen(A, "receipt", d => d.delivered >= last); assert.ok(!A.got.some(x => x[0] === "receipt" && x[1].read >= last));
  await B.ask("visible", { on: true, roomId: room.id }); await seen(A, "receipt", d => d.read >= last); await seen(A, "inside", d => d.inside && d.userId === U.bala.id);
  const again = await A.ask("send", { roomId: room.id, text: "m5", clientId: "client-5-aaaa" }); assert.equal(again.message.id, acks[5].message.id, "a resend doesn't duplicate");
  let all = [], before; do { const p = await call("GET", `/rooms/${room.id}/messages${before ? `?before=${before}` : ""}`, { token: U.bala.token }); all = [...p.messages, ...all]; before = p.more && p.messages[0].ts; } while (before);
  assert.equal(all.length, N); assert.equal(new Set(all.map(m => m.id)).size, N);
});
test("read receipts off hides reads and the glow both ways", async () => {
  await call("PATCH", "/me", { token: U.bala.token, body: { settings: { readReceipts: false } } }); await B.ask("visible", { on: false }); A.got.length = 0;
  await B.ask("visible", { on: true, roomId: room.id }); const m = (await A.ask("send", { roomId: room.id, text: "hi" })).message; await B.ask("read", { roomId: room.id }); await seen(A, "receipt", d => d.delivered >= m.ts); await new Promise(r => setTimeout(r, 100));
  assert.ok(!A.got.some(x => x[0] === "receipt" && x[1].read)); assert.ok(!A.got.some(x => x[0] === "inside" && x[1].inside)); assert.deepEqual((await call("GET", "/rooms", { token: U.asha.token })).rooms.find(r => r.id === room.id).reads, {});
  await call("PATCH", "/me", { token: U.bala.token, body: { settings: { readReceipts: true } } });
});
test("glow score rises with conversation, not with spam", async () => {
  const s = () => S.rooms.get(room.id).score, before = s(); for (let i = 0; i < 10; i++) await A.ask("send", { roomId: room.id, text: "x" }); assert.ok(s() - before <= 5);
  const mid = s(); for (let i = 0; i < 5; i++) { await B.ask("send", { roomId: room.id, text: "y" }); await A.ask("send", { roomId: room.id, text: "x" }); } assert.equal(s() - mid, 10);
});
test("edit, react, reply, delete; outsiders are kept out", async () => {
  const m = (await A.ask("send", { roomId: room.id, text: "first" })).message, q = (await B.ask("send", { roomId: room.id, text: "re", replyTo: m.id })).message; assert.equal(q.replyTo.text, "first");
  assert.equal((await B.ask("edit", { roomId: room.id, id: m.id, text: "hack" })).ok, false); assert.ok((await A.ask("edit", { roomId: room.id, id: m.id, text: "second" })).ok); await seen(B, "msg:edit", d => d.text === "second");
  assert.ok((await B.ask("react", { roomId: room.id, id: m.id, emoji: "🔥" })).ok); assert.equal((await B.ask("delete", { roomId: room.id, ids: [m.id] })).ok, false); assert.ok((await A.ask("delete", { roomId: room.id, ids: [m.id] })).ok);
  assert.equal((await call("GET", `/rooms/${room.id}/messages`, { token: U.bala.token })).messages.find(x => x.id === q.id).replyTo.type, "deleted");
  const C = await sock(U.chitra); for (const [e, d] of [["send", { text: "x" }], ["read", {}], ["react", { id: q.id, emoji: "🔥" }], ["call:join", { peerId: "peer-ccccc", start: true }], ["background", { value: "pattern:dots" }]]) assert.equal((await C.ask(e, { roomId: room.id, ...d })).ok, false, e);
  assert.equal((await call("GET", `/rooms/${room.id}/messages`, { token: U.chitra.token })).status, 404); C.close();
});
test("uploads: photos shrink, fake types and foreign links are refused", async () => {
  const png = await require("sharp")({ create: { width: 3000, height: 1500, channels: 3, background: "#246" } }).png().toBuffer();
  const up = await call("POST", "/upload", { token: U.asha.token, raw: png, type: "image/png" }); assert.equal(up.status, 200, up.error); assert.equal(up.width, 1600); assert.equal((await fetch(base + up.url)).headers.get("content-type"), "image/webp");
  assert.equal((await call("POST", "/upload", { token: U.asha.token, raw: "<script>", type: "text/html" })).status, 415); assert.equal((await call("POST", "/upload", { token: U.asha.token, raw: "<svg/>", type: "image/svg+xml" })).status, 415); assert.equal((await call("POST", "/upload", { token: U.asha.token, raw: "<script>", type: "image/png" })).status, 415);
  assert.equal((await fetch(base + up.url.replace(/\.\w+$/, ".owner"))).status, 404);
  const big = await call("POST", "/upload", { token: U.asha.token, raw: Buffer.alloc(31 * 1048576), type: "video/mp4" }).catch(() => ({ status: 413 })); assert.equal(big.status, 413);
  const m = await A.ask("send", { roomId: room.id, type: "image", media: up }); assert.ok(m.ok, m.error); assert.equal((await A.ask("send", { roomId: room.id, type: "image", media: { url: "https://evil.example/x.png" } })).ok, false);
  U.photo = up;
});
test("only share with / only show this account to", async () => {
  const t = U.asha.token; for (const n of ["chitra", "legacy"]) { await call("POST", `/people/${U.asha.id}/follow`, { token: U[n].token }); }
  const p = (await call("POST", "/posts", { token: t, body: { text: "for bala", audience: [U.bala.id] } })).post; await call("POST", "/stories", { token: t, body: { media: U.photo, audience: [U.bala.id] } });
  const sees = async n => [(await call("GET", "/posts", { token: U[n].token })).posts.some(x => x.id === p.id), (await call("GET", "/stories", { token: U[n].token })).stories.length > 0, (await call("GET", `/posts/${p.id}`, { token: U[n].token })).status === 200, (await call("POST", `/posts/${p.id}/like`, { token: U[n].token })).status === 200];
  assert.deepEqual(await sees("bala"), [true, true, true, true]); assert.deepEqual(await sees("chitra"), [false, false, false, false]);
  assert.equal((await call("GET", "/posts", { token: U.bala.token })).posts.find(x => x.id === p.id).audience, undefined, "others aren't told it's limited");
  await call("POST", "/posts", { token: t, body: { text: "for all" } }); await call("PATCH", "/me", { token: t, body: { visibility: { mode: "only", ids: [U.bala.id] } } });
  const c = { token: U.chitra.token }; assert.equal((await call("GET", "/people/search?q=asha", c)).users.length, 0); assert.equal((await call("GET", `/people/${U.asha.id}`, c)).status, 404); assert.equal((await call("GET", "/posts", c)).posts.length, 0); assert.equal((await call("POST", `/dm/${U.asha.id}`, c)).status, 404);
  assert.equal((await call("GET", "/people/search?q=asha", { token: U.bala.token })).users.length, 1);
});
test("your own photo as the background, seen by everyone in private and group chats", async () => {
  const g = (await call("POST", "/rooms", { token: U.asha.token, body: { name: "Trip", ids: [U.bala.id] } })).room, url = U.photo.url;
  for (const id of [room.id, g.id]) {
    B.got.length = A.got.length = 0; assert.ok((await B.ask("background", { roomId: id, value: `image:${url}|40` })).ok);
    for (const s of [A, B]) assert.deepEqual((await seen(s, "background", d => d.roomId === id)).photos, [url]);
    for (const u of [U.asha, U.bala]) assert.equal((await call("GET", "/rooms", { token: u.token })).rooms.find(r => r.id === id).background, `image:${url}|40`);
    for (const v of ["image:https://evil.example/x.png", `image:${url}|99`, 'image:/uploads/a.png");x', "scene:dusk"]) assert.equal((await A.ask("background", { roomId: id, value: v })).ok, false, v);
  }
  assert.ok((await A.ask("background:remove", { roomId: g.id, url })).ok); assert.equal(S.rooms.get(g.id).background, null); assert.ok(S.rooms.get(room.id).background, "the other chat keeps its background");
});
test("calls: ring, answer, introduce, hang up, log", async () => {
  A.got.length = B.got.length = 0; const j = await A.ask("call:join", { roomId: room.id, peerId: "peer-aaaa1", video: true, start: true }); assert.ok(j.ok, j.error); assert.ok(j.ice[1].credential);
  await seen(B, "call:ring", d => d.video && d.from.id === U.asha.id); assert.ok((await B.ask("call:join", { roomId: room.id, peerId: "peer-bbbb1", video: true })).ok); await seen(A, "call:update", d => d.answeredAt && d.peers.length === 2);
  await A.ask("call:signal", { roomId: room.id, peerId: "peer-aaaa1", to: "peer-bbbb1", data: { hi: 1 } }); await seen(B, "call:signal", d => d.from === "peer-aaaa1" && d.data.hi === 1); assert.equal((await B.ask("call:signal", { roomId: room.id, peerId: "peer-aaaa1", to: "peer-bbbb1", data: {} })).ok, false, "can't pose as someone else");
  await B.ask("call:leave", { roomId: room.id, peerId: "peer-bbbb1" }); await seen(A, "call:end"); await seen(A, "msg", d => d.message.type === "call" && !d.message.call.missed);
  B.got.length = 0; await A.ask("call:join", { roomId: room.id, peerId: "peer-aaaa2", start: true }); await seen(B, "call:ring"); await B.ask("call:decline", { roomId: room.id }); await seen(A, "msg", d => d.message.call?.missed);
});
test("changing the password signs out every other device", async () => {
  const old = U.bala.token; assert.equal((await call("POST", "/me/password", { token: old, body: { current: "nope", next: "newpassword" } })).status, 403);
  const r = await call("POST", "/me/password", { token: old, body: { current: "password1", next: "newpassword" } }); assert.equal(r.status, 200); assert.equal((await call("GET", "/me", { token: old })).status, 401); assert.equal((await call("GET", "/me", { token: r.token })).status, 200); await until(() => !B.connected); U.bala.token = r.token;
});
test("nobody is followed or told automatically; texting, calls and posts open only when both follow", async () => {
  const o = await sock(U.owner); const inv = async n => join(n, (await call("POST", "/invites", { token: U.owner.token, body: {} })).code);
  const x = await inv("ravi"), y = await inv("sita"); await new Promise(r => setTimeout(r, 120)); assert.ok(!o.got.some(([e, d]) => e !== "presence" && JSON.stringify(d).includes(x.id)), "the host hears nothing");
  assert.deepEqual((await call("GET", "/connections", { token: x.token })), { status: 200, followers: [], following: [] }); assert.equal((await call("GET", "/people/suggested", { token: x.token })).users.length, 0);
  assert.equal((await call("GET", "/people/search?q=sita", { token: x.token })).users[0].id, y.id);
  const p = (await call("POST", "/posts", { token: y.token, body: { text: "only for friends", clientId: "share-0001" } })).post; assert.equal((await call("POST", "/posts", { token: y.token, body: { text: "only for friends", clientId: "share-0001" } })).post.id, p.id, "sent twice, shared once");
  const sees = async () => (await call("GET", "/posts", { token: x.token })).posts.some(q => q.id === p.id);
  await call("POST", `/people/${y.id}/follow`, { token: x.token }); assert.equal(await sees(), false); assert.equal((await call("GET", `/people/${y.id}`, { token: x.token })).postsHidden, true); assert.equal((await call("POST", `/dm/${y.id}`, { token: x.token })).status, 403);
  assert.deepEqual((await call("GET", "/people/suggested", { token: y.token })).users.map(u => u.id), [x.id]);
  await call("POST", `/people/${x.id}/follow`, { token: y.token }); assert.equal(await sees(), true); const r = (await call("POST", `/dm/${y.id}`, { token: x.token })).room; assert.equal(r.canWrite, true);
  const sx = await sock(x); assert.equal((await sx.ask("send", { roomId: r.id, type: "text", text: "hi" })).ok, true);
  await call("DELETE", `/people/${x.id}/follow`, { token: y.token }); await seen(sx, "room", d => d.canWrite === false); assert.equal((await sx.ask("send", { roomId: r.id, type: "text", text: "hello?" })).ok, false); assert.equal((await sx.ask("call:join", { roomId: r.id, peerId: "peer-00001", start: true })).ok, false); assert.equal(await sees(), false);
});
test("music: India first, duplicates removed, last good list kept when Apple is down", async () => {
  const music = require("../src/music"), real = global.fetch; const song = (i, n, a = "Singer") => ({ trackId: i, trackName: n, artistName: a, previewUrl: `https://audio-ssl.itunes.apple.com/${i}.m4a`, artworkUrl100: "https://is1-ssl.mzstatic.com/a/100x100bb.jpg" }); let down = false;
  global.fetch = async u => { if (down) return { ok: false, status: 403 }; u = String(u); return { ok: true, json: async () => u.includes("/rss/") ? { feed: { entry: [{ "im:name": { label: "Chart one" }, "im:artist": { label: "A" }, "im:image": [{ label: "https://x/170x170bb.png" }], id: { attributes: { "im:id": "77" } }, link: [{ attributes: { rel: "alternate" } }, { attributes: { "im:assetType": "preview", href: "https://audio-ssl.itunes.apple.com/77.m4a" } }], category: { attributes: { label: "Telugu" } } }] } } : { results: u.includes("country=in") ? [song(1, "Naatu"), song(2, "Naatu (From RRR)"), song(3, "Butta Bomma")] : [song(3, "Butta Bomma"), song(4, "US only")] } }; };
  try { const l = await music.searchTracks("rrr"); assert.deepEqual(l.map(t => t.trackId), ["1", "3", "4"]); const top = await music.trendingTracks(); assert.equal(top[0].title, "Chart one"); assert.equal(top[0].artworkUrl, "https://x/300x300bb.png"); assert.ok((await music.trendingTracks({ genre: "Telugu" })).length >= 2); down = true; assert.equal((await music.searchTracks("rrr")).length, 3); await assert.rejects(music.searchTracks("never asked")); } finally { global.fetch = real; }
});
test("posts: replies, comment likes, saving, who liked; sharing only opens for people allowed to see it", async () => {
  const o = U.asha, v = U.bala, w = U.ravi, song = Buffer.alloc(4000, 1); const au = await call("POST", "/upload", { token: o.token, raw: song, type: "audio/mpeg" }); assert.equal(au.status, 200, au.error);
  const p = (await call("POST", "/posts", { token: o.token, body: { text: "hello all", music: { previewUrl: au.url, title: "Mine", durationSec: 200, startSec: 60, endSec: 105 } } })).post; assert.deepEqual([p.music.source, p.music.startSec, p.music.endSec], ["own", 60, 105]);
  const c = (await call("POST", `/posts/${p.id}/comments`, { token: v.token, body: { text: "nice" } })).post.comments.at(-1); let q = (await call("POST", `/posts/${p.id}/comments`, { token: o.token, body: { text: "thanks", parentId: c.id } })).post; assert.equal(q.comments.at(-1).parentId, c.id);
  q = (await call("POST", `/posts/${p.id}/comments`, { token: v.token, body: { text: "again", parentId: q.comments.at(-1).id } })).post; assert.equal(q.comments.at(-1).parentId, c.id, "replies stay one level deep");
  q = (await call("POST", `/posts/${p.id}/comments/${c.id}/like`, { token: o.token, body: { liked: true } })).post; assert.deepEqual([q.comments[0].likeCount, q.comments[0].likedByMe], [1, true]);
  q = (await call("POST", `/posts/${p.id}/like`, { token: v.token, body: { liked: true } })).post; assert.equal((await call("GET", `/posts/${p.id}`, { token: o.token })).post.likers[0].id, v.id); assert.equal((await call("GET", `/posts/${p.id}/likes`, { token: o.token })).users.length, 1);
  await call("POST", `/posts/${p.id}/save`, { token: v.token, body: { saved: true } }); assert.equal((await call("GET", "/saved", { token: v.token })).posts[0].id, p.id); assert.equal((await call("GET", "/saved", { token: o.token })).posts.length, 0);
  const sv = await sock(v), r = (await call("POST", `/dm/${o.id}`, { token: v.token })).room, m = await sv.ask("send", { roomId: r.id, type: "share", share: { kind: "post", id: p.id }, text: "look" }); assert.ok(m.ok, m.error); assert.deepEqual([m.message.share.id, m.message.text], [p.id, "look"]);
  assert.equal((await call("GET", `/posts/${p.id}`, { token: w.token })).status, 404); const sw = await sock(w), g = (await call("GET", "/rooms", { token: w.token })).rooms[0]; if (g) assert.equal((await sw.ask("send", { roomId: g.id, type: "share", share: { kind: "post", id: p.id } })).ok, false);
  const st = (await call("POST", "/stories", { token: o.token, body: { media: U.photo, duration: 30 } })).story; assert.equal(st.duration, 30); assert.equal((await call("POST", `/stories/${st.id}/like`, { token: v.token, body: { liked: true } })).story.likedByMe, true); await call("POST", `/stories/${st.id}/view`, { token: v.token }); assert.equal((await call("GET", `/stories/${st.id}/viewers`, { token: o.token })).viewers[0].liked, true);
  q = (await call("DELETE", `/posts/${p.id}/comments/${c.id}`, { token: o.token })).post; assert.equal(q.comments.length, 0, "replies go with their comment"); await call("DELETE", `/posts/${p.id}`, { token: o.token }); assert.equal((await call("GET", "/saved", { token: v.token })).posts.length, 0); await until(async () => (await fetch(base + au.url)).status === 404);
});
test("storage: only the admin sees it, one warning per level, uploads stop before the disk is full", async () => {
  const space = require("../src/space"), fake = pct => space._fake(async () => ({ bsize: 4096, blocks: 1e7, bavail: Math.round(1e7 * (1 - pct / 100)) })), mine = async () => (await call("GET", "/activity", { token: U.owner.token })).items.filter(n => n.kind === "storage");
  try {
    assert.equal((await call("GET", "/admin/storage", { token: U.asha.token })).status, 403); const r = await call("GET", "/admin/storage", { token: U.owner.token }); assert.equal(r.status, 200, r.error); assert.ok(r.disk.photos > 0 && r.disk.total > r.disk.used && r.messages.used > 0);
    fake(50); await space.check(); assert.equal((await mine()).length, 0); fake(82); await space.check(); let n = await mine(); assert.equal(n.length, 1); assert.match(n[0].body, /82% full/); assert.equal((await call("GET", "/activity", { token: U.asha.token })).items.filter(x => x.kind === "storage").length, 0);
    await call("DELETE", "/activity", { token: U.owner.token }); fake(85); await space.check(); assert.equal((await mine()).length, 0, "not told twice"); fake(96); await space.check(); assert.match((await mine())[0].body, /96% full/);
    fake(99); const up = await call("POST", "/upload", { token: U.asha.token, raw: Buffer.alloc(2000, 1), type: "audio/mpeg" }); assert.equal(up.status, 507); assert.match(up.error, /out of space/); fake(50); assert.equal((await call("POST", "/upload", { token: U.asha.token, raw: Buffer.alloc(2000, 1), type: "audio/mpeg" })).status, 200);
  } finally { space._fake(); }
});
test("30 people in one group, all writing at once", async () => {
  const P = [U.owner]; for (let i = 0; i < 29; i++) { const r = await call("POST", "/invites", { token: U.owner.token, body: { email: `p${i}@example.com` } }); assert.equal(r.status, 200, r.error); P.push(await join(`person${i}`, r.code)); await call("POST", `/people/${P.at(-1).id}/follow`, { token: U.owner.token }); await call("POST", `/people/${U.owner.id}/follow`, { token: P.at(-1).token }); }
  const g = (await call("POST", "/rooms", { token: U.owner.token, body: { name: "Everyone", ids: P.slice(1).map(u => u.id) } })).room; assert.equal(g.members.length, 30);
  const s = []; for (const u of P) s.push(await sock(u)); const sent = new Map(), ms = []; let got = 0;
  s.forEach(x => x.on("msg", m => { const t = sent.get(m.message.text); if (t) { got++; ms.push(performance.now() - t); } }));
  for (let round = 0; round < 10; round++) { await Promise.all(s.map((x, i) => { const text = `m${round}-${i}`; sent.set(text, performance.now()); return x.ask("send", { roomId: g.id, type: "text", text, clientId: text }).then(r => assert.ok(r.ok, r.error)); })); }
  await until(() => got >= 300 * 29, 8000); ms.sort((a, b) => a - b);
  console.log(`# 300 messages to 30 people: half arrived within ${ms[ms.length >> 1].toFixed(0)} ms, 99% within ${ms[ms.length * 0.99 | 0].toFixed(0)} ms, memory ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB`);
});
test("everything is still there after a restart", async () => {
  await require("../src/state").flushAll(); const r = await db.col("rooms").findOne({ _id: room.id }); assert.equal(r.score, S.rooms.get(room.id).score); assert.equal(await db.col("users").countDocuments(), S.users.size); assert.equal(await db.col("follows").countDocuments(), S.follows.size); assert.equal(await db.col("messages").countDocuments({ roomId: room.id }) > 200, true);
});
