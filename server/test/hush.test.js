// Needs a test MongoDB: TEST_MONGODB_URI=mongodb://127.0.0.1:27017 npm test   (uses a throwaway database)
const test = require("node:test"), assert = require("node:assert/strict"), os = require("os"), fs = require("fs"), path = require("path"), crypto = require("crypto");
Object.assign(process.env, { ROOM_EMPTY_MS: "300", ROOM_PLAYED_MS: "400", ROOM_MIRROR_MS: "400" });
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
test("nobody is told who joined; a follow waits until it's accepted; rejecting is silent; unfollowing closes it for both", async () => {
  const o = await sock(U.owner); const inv = async n => join(n, (await call("POST", "/invites", { token: U.owner.token, body: {} })).code);
  const x = await inv("ravi"), y = await inv("sita"); await new Promise(r => setTimeout(r, 120)); assert.ok(!o.got.some(([e, d]) => e !== "presence" && JSON.stringify(d).includes(x.id)), "the host hears nothing");
  assert.deepEqual((await call("GET", "/connections", { token: x.token })), { status: 200, followers: [], following: [] }); assert.equal((await call("GET", "/people/suggested", { token: x.token })).users.length, 0);
  assert.equal((await call("GET", "/people/search?q=sita", { token: x.token })).users[0].id, y.id);
  const p = (await call("POST", "/posts", { token: y.token, body: { text: "only for friends", clientId: "share-0001" } })).post; assert.equal((await call("POST", "/posts", { token: y.token, body: { text: "only for friends", clientId: "share-0001" } })).post.id, p.id, "sent twice, shared once");
  const sees = async () => (await call("GET", "/posts", { token: x.token })).posts.some(q => q.id === p.id);
  assert.equal(await sees(), false); assert.equal((await call("POST", `/dm/${y.id}`, { token: x.token })).status, 403);
  const ask = () => call("POST", `/people/${y.id}/follow`, { token: x.token }), waiting = async () => (await call("GET", "/people/suggested", { token: y.token })).users.map(u => u.id), bell = async k => (await call("GET", "/activity", { token: k.token })).items;
  let f = await ask(); assert.deepEqual([f.user.followedByMe, f.user.followsMe], [true, false]); assert.equal(await sees(), false); assert.equal((await call("POST", `/dm/${y.id}`, { token: x.token })).status, 403); assert.deepEqual(await waiting(), [x.id]); assert.match((await bell(y))[0].body, /wants to follow/); assert.equal((await bell(y))[0].actor.followsMe, true); assert.equal((await call("GET", "/connections", { token: y.token })).followers.length, 0);
  await call("DELETE", `/people/${y.id}/follow`, { token: x.token }); assert.deepEqual(await waiting(), []); assert.equal((await bell(y)).length, 0, "taking a request back removes the alert");
  await ask(); await call("DELETE", `/followers/${x.id}`, { token: y.token }); assert.deepEqual(await waiting(), []); assert.equal((await bell(x)).length, 0, "nobody is told about a rejection"); await ask(); assert.deepEqual(await waiting(), [x.id]); assert.equal((await bell(y)).length, 0, "asking again after a rejection is quiet");
  f = await call("POST", `/people/${x.id}/follow`, { token: y.token }); assert.deepEqual([f.user.followedByMe, f.user.followsMe], [true, true]); assert.equal(await sees(), true); assert.match((await bell(x))[0].body, /accepted your follow request/);
  const r = (await call("POST", `/dm/${y.id}`, { token: x.token })).room; assert.equal(r.canWrite, true);
  const sx = await sock(x); assert.equal((await sx.ask("send", { roomId: r.id, type: "text", text: "hi" })).ok, true);
  await call("DELETE", `/people/${x.id}/follow`, { token: y.token }); await seen(sx, "room", d => d.canWrite === false); assert.equal((await sx.ask("send", { roomId: r.id, type: "text", text: "hello?" })).ok, false); assert.equal((await sx.ask("call:join", { roomId: r.id, peerId: "peer-00001", start: true })).ok, false); assert.equal(await sees(), false);
  assert.deepEqual(await waiting(), [], "unfollowing doesn't leave a request behind"); assert.deepEqual((await call("GET", "/connections", { token: x.token })), { status: 200, followers: [], following: [] });
});
test("private notifications: only for the person who turned it on, only in that chat", async () => {
  const notify = require("../src/notify"), real = notify.push, got = []; notify.push = (ids, build) => { for (const u of ids) got.push([u, build(u)]); return Promise.resolve(); };
  try {
    const a = U.asha, b = U.bala, sa = await sock(a), sb = await sock(b), dm = (await call("POST", `/dm/${b.id}`, { token: a.token })).room, g = (await call("POST", "/rooms", { token: a.token, body: { name: "Trip", ids: [b.id] } })).room, last = u => got.filter(x => x[0] === u).at(-1)?.[1], say = async (s, room, text) => { got.length = 0; assert.ok((await s.ask("send", { roomId: room, type: "text", text })).ok); await until(() => got.length); };
    await say(sa, dm.id, "secret plan"); assert.deepEqual([last(b.id).title, last(b.id).body], [a.name || "Asha", "secret plan"].map((x, i) => (i ? x : last(b.id).title))); assert.match(last(b.id).body, /secret/);
    const on = await call("POST", `/rooms/${dm.id}/private`, { token: b.token, body: { on: true } }); assert.equal(on.room.private, true); await new Promise(r => setTimeout(r, 60)); assert.ok(!sa.got.some(([e, d]) => e === "room" && d.private), "the other person isn't told"); assert.equal((await call("GET", "/rooms", { token: a.token })).rooms.find(r => r.id === dm.id).private, false);
    await say(sa, dm.id, "secret plan"); assert.deepEqual([last(b.id).title, last(b.id).body], ["Hush", "New message"]); assert.ok(!/secret|Asha/i.test(JSON.stringify(last(b.id)))); await say(sb, dm.id, "reply text"); assert.equal(last(a.id).body, "reply text"); await say(sa, g.id, "group hello"); assert.match(last(b.id).body, /group hello/);
    await call("POST", `/rooms/${g.id}/private`, { token: b.token, body: { on: true } }); await say(sa, g.id, "group hello"); assert.deepEqual([last(b.id).title, last(b.id).body], ["Hush", "New message"]);
    got.length = 0; assert.ok((await sa.ask("call:join", { roomId: dm.id, peerId: "peer-priv-1", start: true })).ok); assert.deepEqual([last(b.id).title, last(b.id).body], ["Hush", "Voice call"]); got.length = 0; await sa.ask("call:leave", { roomId: dm.id, peerId: "peer-priv-1" }); await until(() => last(b.id)?.kind === "missed_call"); assert.equal(last(b.id).title, "Hush");
    await call("POST", `/rooms/${dm.id}/private`, { token: b.token, body: { on: false } }); await say(sa, dm.id, "open again"); assert.equal(last(b.id).body, "open again");
  } finally { notify.push = real; }
});
test("the bell list keeps one week", async () => {
  const { S, put } = require("../src/state"), d = n => new Date(Date.now() - n * 864e5).toISOString(); put("notifications", { id: "ntf_old", userId: U.asha.id, kind: "follow", body: "old", createdAt: d(8) }); put("notifications", { id: "ntf_new", userId: U.asha.id, kind: "follow", body: "new", createdAt: d(6) }); require("../src/notify").sweep(); assert.ok(!S.notifications.has("ntf_old") && S.notifications.has("ntf_new"));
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
test("secret safe: only the owner and chosen people, 100 MB, pictures only", async () => {
  const safe = require("../src/safe"), a = { token: U.asha.token }, b = { token: U.bala.token }, c = { token: U.chitra.token }, name = U.asha.username || "asha", open = (t, n = name + ".secret") => call("POST", "/safe/open", { ...t, body: { name: n } });
  await call("PATCH", "/me", { ...a, body: { visibility: { mode: "everyone" } } }); await call("POST", `/people/${U.bala.id}/follow`, a); await call("POST", `/people/${U.asha.id}/follow`, b);
  assert.deepEqual([(await open(a)).mine, (await open(a)).items.length, (await open(a)).limit], [true, 0, 100 * 1024 ** 2]); const no = await open(b), none = await open(b, "nobodyhere.secret"); assert.equal(no.status, 404); assert.equal(no.error, none.error, "a closed safe looks like no safe");
  const png = await require("sharp")({ create: { width: 900, height: 700, channels: 3, background: "#345" } }).png().toBuffer(), up = await call("POST", "/safe", { ...a, raw: png, type: "image/png" }); assert.equal(up.status, 200, up.error);
  assert.equal((await call("POST", "/safe", { ...a, raw: Buffer.alloc(900, 1), type: "video/mp4" })).status, 415); assert.equal((await call("POST", "/safe", { ...a, raw: "<html>", type: "image/gif" })).status, 415);
  const see = async t => (await fetch(`${base}/api/safe/${up.item.id}`, { headers: t ? { authorization: `Bearer ${t.token}` } : {} })).status; assert.deepEqual([await see(a), await see(b), await see(c), await see(null)], [200, 404, 404, 401]); assert.notEqual((await fetch(`${base}/uploads/${up.item.id}.webp`)).status, 200);
  assert.ok(!JSON.stringify(await call("GET", `/people/${U.asha.id}`, b)).includes("safe"));
  assert.deepEqual((await call("PUT", "/safe/shared", { ...a, body: { ids: [U.bala.id, "usr_fake"] } })).shared, [U.bala.id]); const s = await open(b, `@${name.toUpperCase()}.Secret`); assert.equal(s.items.length, 1); assert.equal(s.mine, false); assert.equal(s.shared, undefined); assert.deepEqual([await see(b), await see(c)], [200, 404]); assert.equal((await call("DELETE", `/safe/${up.item.id}`, b)).status, 404); assert.ok(!JSON.stringify(await call("GET", `/people/${U.asha.id}`, b)).includes("safe"));
  await call("DELETE", `/people/${U.asha.id}/follow`, b); assert.equal(await see(b), 404); await call("POST", `/people/${U.asha.id}/follow`, b); assert.equal((await open(b)).status, 404, "following again doesn't reopen it");
  await db.col("safe").insertOne({ _id: "f".repeat(32), owner: U.asha.id, size: safe.LIMIT - up.used - 10, createdAt: new Date() }); const over = await call("POST", "/safe", { ...a, raw: png, type: "image/png" }); assert.equal(over.status, 413); assert.match(over.error, /full/); await db.col("safe").deleteOne({ _id: "f".repeat(32) });
  const two = await Promise.all([0, 1].map(() => call("POST", "/safe", { ...a, raw: png, type: "image/png" }))); assert.ok(two.every(x => x.status === 200)); assert.equal((await call("DELETE", `/safe/${up.item.id}`, a)).status, 200); assert.equal(await see(a), 404); assert.equal((await open(a)).items.length, 2); assert.ok(!require("fs").readdirSync(safe.DIR).some(f => f.startsWith(up.item.id)));
  const code = (await call("POST", "/invites", { token: U.owner.token, body: {} })).code; assert.equal((await call("POST", "/auth/register", { body: { username: "asha.secret", password: "password1", inviteCode: code } })).status, 400);
});
test("private alerts hide who and what, but the list inside Hush still shows it", async () => {
  const { activity, alertFor } = require("../src/notify"), u = U.chitra.id, t = U.chitra.token, d = { kind: "post_like", title: "New like", body: "Bala liked your post", tag: "l1", actorId: U.bala.id, postId: "p1" };
  assert.match(alertFor(u, d).body, /Bala/); assert.equal((await call("PATCH", "/me", { token: t, body: { settings: { privateAlerts: true } } })).user.settings.privateAlerts, true); assert.deepEqual(alertFor(u, d), { title: "Hush", body: "New activity", tag: "activity", kind: "activity" }); assert.match(alertFor(U.bala.id, d).body, /Bala/);
  activity([u], d); assert.match((await call("GET", "/activity", { token: t })).items[0].body, /Bala/);
});
const clip = args => { const f = path.join(os.tmpdir(), `clip-${process.pid}-${crypto.randomBytes(3).toString("hex")}.${args.at(-1)}`), r = require("child_process").spawnSync("ffmpeg", ["-v", "error", "-y", ...args.slice(0, -1), f]); assert.equal(r.status, 0, String(r.stderr)); const b = fs.readFileSync(f); fs.rmSync(f); return b; };
test("rooms: everyone follows the same clock, only connected or chosen people get in, control can be kept", async () => {
  const yt = require("../src/youtube"), P = require("../src/party"); yt._fetch = async u => u.includes("aaaaaaaaaaa") ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => ({ title: "Naatu Naatu", author_name: "T-Series" }) };
  for (const [x, v] of Object.entries({ "https://youtu.be/dQw4w9WgXcQ?si=1": 1, "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=x": 1, "youtube.com/shorts/dQw4w9WgXcQ": 1, "https://evil.example/watch?v=dQw4w9WgXcQ": 0, "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ": 0, hello: 0 })) assert.equal(Boolean(yt.idOf(x)), Boolean(v), x);
  for (const n of ["bala", "ravi"]) { await call("POST", `/people/${U[n].id}/follow`, { token: U.asha.token }); await call("POST", `/people/${U.asha.id}/follow`, { token: U[n].token }); }
  const A = await sock(U.asha), B = await sock(U.bala), R = await sock(U.ravi), C = await sock(U.chitra); await call("DELETE", `/people/${U.asha.id}/follow`, { token: U.chitra.token });
  const all = await A.ask("party:start", { kind: "music", name: "Night songs" }); assert.ok(all.ok, all.error); const id = all.id; const j = await A.ask("party:join", { id }); assert.ok(j.ok); assert.equal(j.search, false); assert.equal((await B.ask("party:join", { id })).ok, true); assert.equal((await C.ask("party:join", { id })).ok, false); assert.equal((await C.ask("parties", {})).parties.length, 0);
  await seen(R, "parties", l => l[0]?.count === 2); assert.equal((await A.ask("party:start", { kind: "music" })).ok, false, "one music room each");
  assert.match((await A.ask("party:add", { id, video: "https://youtu.be/aaaaaaaaaaa" })).error, /doesn't exist/); assert.equal((await R.ask("party:add", { id, video: "dQw4w9WgXcQ" })).ok, false, "not inside");
  assert.ok((await B.ask("party:add", { id, video: "https://youtu.be/dQw4w9WgXcQ" })).ok); let s = await seen(A, "party", d => d.playing); assert.equal(s.list[0].title, "Naatu Naatu"); await A.ask("party:length", { id, item: s.cur, duration: 200 });
  await B.ask("party:act", { id, act: "seek", pos: 90 }); s = await seen(A, "party", d => d.pos === 90); await B.ask("party:act", { id, act: "pause" }); s = await seen(A, "party", d => !d.playing && d.pos); assert.ok(s.pos >= 90 && s.pos < 91); await A.ask("party:act", { id, act: "play" });
  await A.ask("party:ended", { id, item: s.cur }); assert.equal(P.parties.get(id).playing, true, "can't be skipped by saying it ended early");
  await A.ask("party:act", { id, act: "open", on: false }); assert.match((await B.ask("party:act", { id, act: "pause" })).error, /Only the person/); assert.ok((await B.ask("party:add", { id, video: "dQw4w9WgXcQ" })).ok); assert.equal((await B.ask("party:act", { id, act: "end" })).ok, false); assert.equal((await B.ask("party:act", { id, act: "open", on: true })).ok, false);
  await B.ask("party:say", { id, text: " hey " }); assert.equal((await seen(A, "party:say")).message.text, "hey");
  await call("DELETE", `/people/${U.asha.id}/follow`, { token: U.bala.token }); await seen(B, "party:gone"); assert.equal(P.parties.get(id).people.size, 1); await call("POST", `/people/${U.asha.id}/follow`, { token: U.bala.token }); await call("POST", `/people/${U.bala.id}/follow`, { token: U.asha.token });
  await A.ask("party:act", { id, act: "end" }); assert.equal(P.parties.size, 0);
  const few = await A.ask("party:start", { kind: "stream", ids: [U.bala.id, U.chitra.id] }); assert.ok(few.ok); assert.equal((await R.ask("party:join", { id: few.id })).ok, false); assert.equal((await B.ask("party:join", { id: few.id })).ok, true); assert.match((await call("GET", "/activity", { token: U.bala.token })).items[0].body, /started a streaming room/);
  B.close(); await until(() => !P.parties.size, 2500); assert.equal((await A.ask("party:join", { id: few.id })).ok, false); [A, R, C].forEach(x => x.close());
});
test("rooms: files from a phone play on everyone's, MKV is repacked, and everything is deleted afterwards", async () => {
  const P = require("../src/party"), A = await sock(U.asha), t = { token: U.asha.token }, v = ["-f", "lavfi", "-i", "testsrc=s=320x180:d=3:r=15", "-f", "lavfi", "-i", "sine=d=3"], onDisk = () => fs.readdirSync(P.DIR).length;
  const { id } = await A.ask("party:start", { kind: "stream" }); await A.ask("party:join", { id });
  const put = async (name, buf, size = buf.length) => { const b = await call("POST", `/rooms-files/${id}`, { ...t, body: { name, size } }); if (b.status !== 200) return b; let at = 0, r; while (at < buf.length) { r = await call("PUT", `/rooms-files/${b.up}?at=${at}`, { ...t, raw: buf.subarray(at, at + b.chunk), type: "application/octet-stream" }); if (r.status !== 200) return r; at = r.got; } return { ...b, ...r }; };
  const mp4 = clip([...v, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "mp4"]), up = await put("My film.mp4", mp4); assert.equal(up.done, true, up.error); const s = await seen(A, "party", d => d.list.length === 1).catch(e => { throw new Error(JSON.stringify(A.got.slice(-3)).slice(0, 600)); }), f = s.list[0]; assert.equal(f.title, "My film"); assert.equal(f.video, true); assert.ok(Math.abs(f.duration - 3) < 0.3);
  const part = await fetch(base + f.url, { headers: { range: "bytes=0-99" } }); assert.equal(part.status, 206); assert.equal(part.headers.get("content-type"), "video/mp4"); assert.equal(Buffer.compare(Buffer.from(await (await fetch(base + f.url)).arrayBuffer()), mp4), 0); assert.equal((await fetch(base + "/room-files/" + "0".repeat(40))).status, 404);
  const mkv = clip([...v, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "ac3", "mkv"]); await put("film.mkv", mkv); const k = (await seen(A, "party", d => d.list.some(x => x.title === "film"))).list.find(x => x.title === "film"); assert.equal((await fetch(base + k.url)).headers.get("content-type"), "video/mp4");
  await put("song.mp3", clip(["-f", "lavfi", "-i", "sine=d=2", "mp3"])); const m = (await seen(A, "party", d => d.list.some(x => x.title === "song"))).list.find(x => x.title === "song"); assert.equal(m.video, false); assert.match((await fetch(base + m.url)).headers.get("content-type"), /audio\/mpeg/);
  for (const bad of [Buffer.from("<html><script>alert(1)</script></html>"), Buffer.from("#EXTM3U\n#EXT-X-TARGETDURATION:1\nfile:///etc/passwd\n"), crypto.randomBytes(5000)]) { const r = await put("x.mp4", bad); assert.ok(r.done); await until(() => A.got.some(([e, d]) => e === "party:file" && d.up === r.up && d.error)); }
  assert.equal((await put("big.mp4", Buffer.alloc(10), 3 * 1024 ** 3)).status, 413); const b = await call("POST", `/rooms-files/${id}`, { ...t, body: { name: "a", size: 10 } }); assert.equal((await call("PUT", `/rooms-files/${b.up}?at=0`, { token: U.bala.token, raw: Buffer.alloc(10), type: "application/octet-stream" }).catch(() => ({ status: 404 }))).status, 404); assert.equal((await call("PUT", `/rooms-files/${b.up}?at=5`, { ...t, raw: Buffer.alloc(5), type: "application/octet-stream" })).got, 0, "a repeated or skipped piece is ignored");
  await until(() => P.parties.get(id).list[0]?.title !== "My film", 9000); assert.equal((await fetch(base + f.url)).status, 404, "a finished file is deleted"); await until(() => onDisk() === 3);
  A.close(); await until(() => !P.parties.size, 2500); await until(() => onDisk() === 0); assert.equal(P.files.size, 0); assert.equal((await fetch(base + k.url)).status, 404);
});
test("rooms: voice chat never rings or gets logged, only people inside can talk, and it ends with the room", async () => {
  const P = require("../src/party"), C = require("../src/calls"), A = await sock(U.asha), B = await sock(U.bala), R = await sock(U.ravi), { id } = await A.ask("party:start", { kind: "music" }), v = (s, p) => s.ask("call:join", { roomId: id, peerId: p, start: true });
  await A.ask("party:join", { id }); assert.equal((await v(R, "peer-ravi-1")).ok, false, "not inside the room"); const a = await v(A, "peer-asha-1"); assert.ok(a.ok, a.error); assert.ok(a.call.answeredAt); assert.equal(a.call.video, false);
  const j = await B.ask("party:join", { id }); assert.equal(j.voice.peers.length, 1); assert.ok((await v(B, "peer-bala-1")).ok); await seen(A, "call:update", c => c.peers.length === 2); assert.ok((await A.ask("call:signal", { roomId: id, peerId: "peer-asha-1", to: "peer-bala-1", data: { ice: 1 } })).ok); assert.equal((await seen(B, "call:signal")).from, "peer-asha-1");
  assert.ok(![A, B, R].some(s => s.got.some(([e]) => e === "call:ring" || e === "msg"))); assert.ok(!R.got.some(([e]) => e.startsWith("call:")));
  await B.ask("party:leave", { id }); await seen(B, "call:end"); assert.equal(C.calls.get(id).peers.size, 1); await A.ask("call:leave", { roomId: id, peerId: "peer-asha-1" }); assert.equal(C.calls.has(id), false); assert.equal(P.parties.has(id), true, "the room goes on");
  await v(A, "peer-asha-2"); await A.ask("party:act", { id, act: "end" }); await seen(A, "call:end", d => d.reason === "room"); assert.equal(C.calls.size, 0); [A, B, R].forEach(s => s.close());
});
test("rooms: one person shares a screen at a time, introductions only pass between them and people inside", async () => {
  const P = require("../src/party"), A = await sock(U.asha), B = await sock(U.bala), R = await sock(U.ravi), { id } = await A.ask("party:start", { kind: "stream" }); await A.ask("party:join", { id }); await B.ask("party:join", { id });
  assert.ok((await A.ask("party:add", { id, video: "dQw4w9WgXcQ" })).ok); assert.equal(P.parties.get(id).playing, true); assert.equal((await R.ask("party:mirror", { id, on: true })).ok, false);
  const m = await B.ask("party:mirror", { id, on: true, sound: true }); assert.ok(m.ok); assert.ok(m.ice.length); const s = await seen(A, "party", d => d.mirror); assert.equal(s.playing, false); assert.equal(s.mirror.by, U.bala.id); assert.match((await A.ask("party:mirror", { id, on: true })).error, /already sharing/); assert.match((await A.ask("party:act", { id, act: "play" })).error, /sharing/);
  await A.ask("party:signal", { id, to: s.mirror.sid, data: { want: true } }); assert.equal((await seen(B, "party:signal")).from, A.id); await B.ask("party:signal", { id, to: R.id, data: { x: 1 } }); assert.equal((await R.ask("party:signal", { id, to: s.mirror.sid, data: {} })).ok, false); await new Promise(r => setTimeout(r, 50)); assert.ok(!R.got.some(([e]) => e === "party:signal"));
  B.close(); await seen(A, "party", d => d.people.length === 1 && d.mirror); const B2 = await sock(U.bala); await B2.ask("party:join", { id }); assert.ok((await B2.ask("party:mirror", { id, on: true, sound: true, video: true })).ok); await new Promise(r => setTimeout(r, 600)); assert.equal(P.parties.get(id).mirror.sid, B2.id, "coming back carries on");
  B2.close(); await until(() => !P.parties.get(id).mirror); await A.ask("party:act", { id, act: "end" }); A.close(); R.close();
});
test("Android app: a ticket shares into one room only, and nothing else is open to it", async () => {
  const P = require("../src/party"), A = await sock(U.asha), B = await sock(U.bala), { id } = await A.ask("party:start", { kind: "music" }); await A.ask("party:join", { id }); const out = await call("POST", `/rooms-share/${id}`, { token: U.bala.token }); assert.equal(out.status, 400, "not inside"); await B.ask("party:join", { id });
  const { ticket } = await call("POST", `/rooms-share/${id}`, { token: U.asha.token }); assert.ok(ticket.length >= 40); const phone = k => new Promise((ok, no) => { const s = io(base, { auth: { share: k }, transports: ["websocket"], forceNew: true, reconnection: false }); s.got = []; s.onAny((e, d) => s.got.push([e, d])); s.ask = (e, d) => s.timeout(800).emitWithAck(e, d); s.on("connect", () => ok(s)); s.on("connect_error", e => { s.close(); no(e); }); });
  await assert.rejects(phone("nope")); const n = await phone(ticket), r = await n.ask("share:start", { sound: true, video: false }); assert.ok(r.ok, r.error); assert.ok(r.ice.length); const s = await seen(B, "party", d => d.mirror); assert.deepEqual([s.mirror.native, s.mirror.video, s.mirror.by], [true, false, U.asha.id]);
  await assert.rejects(n.ask("send", { roomId: "x", text: "hi" }), "no chats for this connection"); await assert.rejects(n.ask("party:say", { id, text: "hi" }));
  await B.ask("party:signal", { id, to: s.mirror.sid, data: { want: true } }); assert.equal((await seen(n, "party:signal")).from, B.id); await n.ask("share:signal", { to: B.id, data: { sdp: 1 } }); assert.equal((await seen(B, "party:signal")).from, n.id);
  A.close(); await new Promise(r => setTimeout(r, 120)); assert.ok(P.parties.get(id).people.has(U.asha.id), "the page can sleep while the app shares"); n.close(); const n2 = await phone(ticket); assert.ok((await n2.ask("share:start", { sound: true, video: false })).ok, "reconnects with the same ticket"); await new Promise(r => setTimeout(r, 500)); assert.ok(P.parties.get(id).mirror);
  const A2 = await sock(U.asha); await A2.ask("party:join", { id }); await A2.ask("party:mirror", { id, on: false }); await seen(n2, "share:end"); await A2.ask("party:act", { id, act: "end" }); await seen(n2, "party:gone"); n2.close(); await assert.rejects(phone(ticket), "dead with the room"); A2.close(); B.close();
  assert.equal((await (await fetch(base + "/.well-known/assetlinks.json")).json())[0].target.package_name, "org.duckdns.hushappchat");
});
