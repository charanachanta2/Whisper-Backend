// Music rooms and streaming rooms. Everyone in a room hears or sees the same moment.
// The server doesn't play anything. It only remembers what is on, and where it was at which time; each phone follows that.
// Rooms live in memory and are gone when the last person leaves, together with every file that was added from a phone.
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { spawn } = require("child_process"), { pipeline } = require("stream/promises"), { Transform } = require("stream");
const config = require("./config"), soc = require("./social"), rooms = require("./rooms"), notify = require("./notify"), youtube = require("./youtube"), { ffmpegPath } = require("./media");
const calls = require("./calls");
const DIR = path.join(config.dataDir, "rooms"), MB = 1024 ** 2, CHUNK = 4 * MB, MAX_FILE = (Number(process.env.ROOM_FILE_MB) || 2048) * MB, MAX_ALL = (Number(process.env.ROOM_TOTAL_MB) || 12288) * MB;
const LEAD = 1200, EMPTY_MS = Number(process.env.ROOM_EMPTY_MS) || 90e3, IDLE_UPLOAD = 30 * 60e3, PLAYED_MS = Number(process.env.ROOM_PLAYED_MS) || 5 * 60e3, FORGOTTEN_MS = 2 * 3600e3, MIRROR_MS = Number(process.env.ROOM_MIRROR_MS) || 5 * 60e3, NATIVE_MS = Number(process.env.ROOM_MIRROR_MS) || 30e3, MAX_LIST = 60;
fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR, { recursive: true });
const parties = new Map(), files = new Map(), uploads = new Map(); // files: token -> { path, type, party }
let io = null;
calls.use(id => { const p = parties.get(id); return p ? { id: p.id, party: true, direct: false, name: p.name, members: [...p.people.keys()] } : null; });
const fail = (m, status = 400) => Object.assign(new Error(m), { soft: true, status });
const rid = n => crypto.randomBytes(n).toString("hex");

const mayJoin = (p, u) => p.owner === u || (Boolean(soc.active(p.owner)) && soc.connected(p.owner, u) && (!p.ids || p.ids.includes(u)));
const mayControl = (p, u) => p.open || p.owner === u || !p.people.has(p.owner);
const cur = p => p.list[p.i] || null;
const place = p => { const d = cur(p)?.duration, t = p.playing ? p.pos + Math.max(0, Date.now() - p.at) / 1000 : p.pos; return d ? Math.min(d, t) : t; };
const people = p => [...p.people.keys()].map(soc.active).filter(Boolean).map(soc.person);
const view = p => ({ id: p.id, kind: p.kind, name: p.name, owner: p.owner, open: p.open, people: people(p), list: p.list, cur: cur(p)?.id || null, mirror: p.mirror || null, playing: p.playing, pos: p.pos, at: p.at, rev: p.rev, now: Date.now() });
const card = p => ({ id: p.id, kind: p.kind, name: p.name, owner: soc.person(soc.active(p.owner) || { id: p.owner, name: "" }), count: p.people.size, people: people(p).slice(0, 4), title: p.mirror ? `${soc.active(p.mirror.by)?.name.split(" ")[0] || "Someone"} is sharing ${p.mirror.video ? "their screen" : "music"}` : cur(p)?.title || null, playing: p.playing });
const listFor = u => [...parties.values()].filter(p => mayJoin(p, u)).map(card);
function send(p) { p.rev++; p.used = Date.now(); plan(p); io?.to(`p:${p.id}`).emit("party", view(p)); lobby(); }
let lobbyTimer = null;
const lobby = () => { lobbyTimer ||= setTimeout(() => { lobbyTimer = null; for (const u of rooms.online.keys()) io?.to(`u:${u}`).emit("parties", listFor(u)); }, 250); };
// Moves on by itself when something ends, so the room keeps going even if every phone is locked.
function plan(p) { clearTimeout(p.timer); const c = cur(p); if (p.playing && c?.duration) p.timer = setTimeout(() => parties.has(p.id) && cur(p)?.id === c.id && p.playing && next(p), Math.min(2 ** 31 - 1, Math.max(0, (c.duration - p.pos) * 1000 - (Date.now() - p.at)) + 1500)); }
function play(p, i, pos = 0) { p.i = i; p.pos = pos; p.done = false; p.playing = Boolean(cur(p)) && !p.mirror; p.at = Date.now() + LEAD; send(p); }
// A file that has finished is deleted a few minutes later, unless someone starts it again.
function spent(p, x) { if (x?.src === "file") setTimeout(() => { if (!parties.has(p.id) || cur(p)?.id === x.id && !p.done) return; const i = p.list.indexOf(x); if (i < 0) return; p.list.splice(i, 1); dropFile(x.token); if (i <= p.i) p.i--; if (p.i < 0 || p.done) { p.pos = cur(p)?.duration || 0; p.playing = false; p.done = true; } send(p); }, PLAYED_MS).unref(); }
function next(p) { spent(p, cur(p)); if (p.i + 1 < p.list.length) return play(p, p.i + 1); const d = cur(p)?.duration; p.pos = d || place(p); p.playing = false; p.done = true; p.at = Date.now(); send(p); }
function append(p, item) { p.list.push(item); if (!cur(p) || p.done) play(p, p.list.length - 1); else send(p); }
// Rooms left open with nothing playing for two hours close, so a forgotten phone can't hold files on the server.
setInterval(() => { for (const p of parties.values()) if (!p.playing && !p.mirror && Date.now() - p.used > FORGOTTEN_MS) close(p); }, 10 * 60e3).unref();
const dropFile = token => { const f = files.get(token); if (!f) return; files.delete(token); fs.rm(f.path, { force: true }, () => {}); };
function close(p) {
  if (!parties.has(p.id)) return; calls.out(io, p.id); parties.delete(p.id); clearTimeout(p.timer); clearTimeout(p.empty);
  for (const [k, u] of uploads) if (u.party === p.id) cancel(k); for (const [t, f] of files) if (f.party === p.id) dropFile(t);
  io?.to(`p:${p.id}`).emit("party:gone", { id: p.id }); io?.in(`p:${p.id}`).socketsLeave(`p:${p.id}`); lobby();
}
// A phone that only lost its signal keeps its place in the voice chat for a few seconds (calls.js waits for it).
function leave(p, u, sid, lost) {
  const s = p.people.get(u); if (!s?.delete(sid)) return; if (p.mirror?.sid === sid) {
    // Switching to another app can cut this line while the picture itself still flows between the devices, so it isn't ended at once.
    const m = p.mirror; if (lost) setTimeout(() => { if (p.mirror === m && parties.has(p.id)) { p.mirror = null; send(p); } }, m.native ? NATIVE_MS : MIRROR_MS).unref(); else { p.mirror = null; if (s.size) send(p); }
  } if (s.size) return; if (!lost) calls.out(io, p.id, u); p.people.delete(u);
  if (!p.people.size) { clearTimeout(p.empty); p.empty = setTimeout(() => !p.people.size && close(p), EMPTY_MS); }
  send(p);
}
const get = (id, u) => { const p = parties.get(String(id)); if (!p || !mayJoin(p, u)) throw fail("This room has ended.", 404); return p; };
// After two people stop following each other, nobody stays in a room they could no longer join.
function recheck() { for (const p of parties.values()) for (const [u, s] of [...p.people]) if (!mayJoin(p, u)) for (const sid of [...s]) { io?.to(sid).emit("party:gone", { id: p.id }); io?.in(sid).socketsLeave(`p:${p.id}`); leave(p, u, sid); } lobby(); }

function attach(server, socket, on) {
  io = server; const me = socket.user.id, said = []; let adds = [];
  const inside = id => { const p = get(id, me); if (!p.people.get(me)?.has(socket.id)) throw fail("Join the room first."); return p; };
  on("parties", () => ({ parties: listFor(me) }));
  on("party:start", ({ kind, name, ids }) => {
    if (!["music", "stream"].includes(kind)) throw fail("Choose a room."); if (parties.size >= 40) throw fail("There are too many rooms right now. Try again later.");
    const mine = [...parties.values()].filter(p => p.owner === me); if (mine.some(p => p.kind === kind && p.people.size)) throw fail(`You already have a ${kind === "music" ? "music" : "streaming"} room. End that one first.`);
    mine.filter(p => p.kind === kind).forEach(close);
    const who = Array.isArray(ids) ? [...new Set(ids.map(String))].filter(u => u !== me && soc.active(u) && soc.connected(me, u)).slice(0, 200) : null; if (who && !who.length) throw fail("Choose at least one person.");
    const first = socket.user.name.split(" ")[0], p = { id: "pty_" + rid(8), kind, name: String(name || "").trim().slice(0, 50) || `${first}'s ${kind === "music" ? "music" : "stream"}`, owner: me, ids: who, open: true, people: new Map(), list: [], i: -1, playing: false, pos: 0, at: Date.now(), rev: 0, done: false, chat: [], used: Date.now() };
    parties.set(p.id, p); p.empty = setTimeout(() => !p.people.size && close(p), EMPTY_MS); lobby();
    if (who) notify.activity(who, { kind: "party", title: p.name, body: `${socket.user.name} started a ${kind === "music" ? "music" : "streaming"} room`, tag: p.id, actorId: me, partyId: p.id });
    return { id: p.id };
  });
  on("party:join", ({ id }) => {
    const p = get(id, me); for (const o of parties.values()) if (o !== p) { leave(o, me, socket.id); socket.leave(`p:${o.id}`); }
    clearTimeout(p.empty); if (!p.people.has(me)) p.people.set(me, new Set()); p.people.get(me).add(socket.id); socket.join(`p:${p.id}`); send(p); return { party: view(p), chat: p.chat, search: youtube.ready(), voice: calls.voiceOf(p.id) };
  });
  on("party:leave", ({ id }) => { const p = parties.get(String(id)); if (p) { socket.leave(`p:${p.id}`); leave(p, me, socket.id); } });
  // Sharing a screen or its sound: the server only says who is sharing and passes the phones' introductions along.
  on("party:mirror", ({ id, on: want, sound, video }) => {
    const p = inside(id), m = p.mirror; if (!want) { if (m && (m.by === me || p.owner === me)) { if (m.native) io.to(m.sid).emit("share:end", { id: p.id }); p.mirror = null; send(p); } return; }
    if (!mayControl(p, me)) throw fail("Only the person who started the room can do that."); if (m && m.by !== me) throw fail(`${soc.active(m.by)?.name.split(" ")[0] || "Someone"} is already sharing.`);
    if (m?.native) io.to(m.sid).emit("share:end", { id: p.id });
    hush(p); p.mirror = { by: me, sid: socket.id, sound: Boolean(sound), video: Boolean(video) }; send(p); return { ice: calls.iceServers(me) };
  });
  on("party:ice", ({ id }) => { inside(id); return { ice: calls.iceServers(me) }; });
  on("party:signal", ({ id, to, data }) => {
    const p = inside(id), m = p.mirror; if (!m || (m.sid !== socket.id && m.sid !== to)) return; if (![...p.people.values()].some(s => s.has(to))) return;
    if (JSON.stringify(data || null).length > 200000) throw fail("That didn't work."); io.to(to).emit("party:signal", { id: p.id, from: socket.id, data });
  });
  on("party:clock", () => ({ now: Date.now() }));
  on("party:add", async ({ id, video }) => {
    const p = inside(id), v = youtube.idOf(video); if (!v) throw fail("That isn't a YouTube link."); if (p.list.length >= MAX_LIST) throw fail("The list is full. Remove something first.");
    adds = adds.filter(t => t > Date.now() - 60e3); if (adds.push(Date.now()) > 20) throw fail("That's a lot at once. Wait a moment.");
    const info = await youtube.info(v); if (!parties.has(p.id)) throw fail("This room has ended.");
    append(p, { id: rid(6), src: "yt", video: v, title: info.title, sub: info.sub, thumb: `https://i.ytimg.com/vi/${v}/mqdefault.jpg`, duration: info.duration || null, by: me });
  });
  on("party:act", ({ id, act, item, pos, on: want }) => {
    const p = inside(id), i = item ? p.list.findIndex(x => x.id === item) : -1, c = cur(p);
    if (act === "remove") {
      const x = p.list[i]; if (!x) return; if (x.by !== me && !mayControl(p, me)) throw fail("Only the person who started the room can do that.");
      p.list.splice(i, 1); if (x.src === "file") dropFile(x.token);
      if (i < p.i) { p.i--; return send(p); } if (i > p.i) return send(p);
      if (p.list[i]) return play(p, i); p.i = p.list.length - 1; p.pos = cur(p)?.duration || 0; p.playing = false; p.done = true; p.at = Date.now(); return send(p);
    }
    if (act === "end") { if (p.owner !== me) throw fail("Only the person who started the room can end it."); return close(p); }
    if (act === "open") { if (p.owner !== me) throw fail("Only the person who started the room can change this."); p.open = Boolean(want); return send(p); }
    if (!mayControl(p, me)) throw fail("Only the person who started the room can do that."); if (!c) return;
    if (p.mirror && ["play", "next", "jump"].includes(act)) throw fail("Someone is sharing right now. Stop that first.");
    if (act === "play") { if (p.playing) return; if (p.done) return play(p, p.i); p.playing = true; p.at = Date.now() + 400; return send(p); }
    if (act === "pause") { if (!p.playing) return; p.pos = place(p); p.playing = false; p.at = Date.now(); return send(p); }
    if (act === "seek") { const t = Number(pos); if (!Number.isFinite(t) || t < 0) return; p.pos = Math.min(t, c.duration ? Math.max(0, c.duration - 1) : 864e2); p.done = false; p.at = Date.now() + (p.playing ? 600 : 0); return send(p); }
    if (act === "next") return p.list[p.i + 1] ? play(p, p.i + 1) : undefined;
    if (act === "jump" && i >= 0) return play(p, i);
  });
  // Phones report how long something is, and when it has finished.
  on("party:length", ({ id, item, duration }) => { const p = inside(id), x = p.list.find(y => y.id === item), d = Number(duration); if (x && !x.duration && d > 1 && d < 86400) { x.duration = Math.round(d * 10) / 10; send(p); } });
  on("party:ended", ({ id, item }) => { const p = inside(id), c = cur(p); if (c?.id === item && p.playing && (!c.duration || place(p) > c.duration - 4)) next(p); });
  on("party:broken", ({ id, item, why }) => { const p = inside(id), c = cur(p); if (c?.id !== item || c.src !== "yt" || ![100, 101, 150].includes(why)) return; c.error = "YouTube doesn't allow this one to play here"; next(p); });
  on("party:say", ({ id, text }) => {
    const p = inside(id), t = String(text || "").trim().slice(0, 500); if (!t) return; while (said[0] < Date.now() - 10e3) said.shift(); if (said.push(Date.now()) > 15) throw fail("Slow down a little.");
    const m = { id: rid(6), user: soc.person(socket.user), text: t, ts: Date.now() }; p.chat.push(m); if (p.chat.length > 100) p.chat.shift(); io.to(`p:${p.id}`).emit("party:say", { id: p.id, message: m });
  });
  socket.on("disconnect", () => { for (const p of parties.values()) leave(p, me, socket.id, true); });
}

// ---- The Android app shares the phone's screen by itself, because the web page is paused while other apps are open.
// The page asks for a ticket and hands it to the app. A ticket opens one room, for sharing only, and dies with the room.
const tickets = new Map(), TICKET_MS = 3 * 60e3;
setInterval(() => { for (const [k, t] of tickets) if (!parties.has(t.party) || (!t.used && t.until < Date.now())) tickets.delete(k); }, 60e3).unref();
const hush = p => { if (p.playing) { p.pos = place(p); p.playing = false; p.at = Date.now(); } };
function ticket(me, id) {
  const p = get(id, me); if (!p.people.has(me)) throw fail("Join the room first."); if (!mayControl(p, me)) throw fail("Only the person who started the room can do that.", 403);
  if (p.mirror && p.mirror.by !== me) throw fail(`${soc.active(p.mirror.by)?.name.split(" ")[0] || "Someone"} is already sharing.`, 409);
  for (const [k, t] of tickets) if (t.user === me) tickets.delete(k); const k = rid(24); tickets.set(k, { party: p.id, user: me, until: Date.now() + TICKET_MS, used: false }); return { ticket: k };
}
function redeem(k) {
  const t = typeof k === "string" ? tickets.get(k) : null, u = t && soc.active(t.user), p = t && parties.get(t.party);
  if (!u || !p || !mayJoin(p, t.user) || (!t.used && t.until < Date.now())) return null; t.used = true; return { user: u, party: p.id };
}
function attachShare(server, socket) {
  io = server; const me = socket.user.id, p = parties.get(socket.share); if (!p) return socket.disconnect(true);
  const on = (ev, fn) => socket.on(ev, (d, cb) => { const ack = typeof cb === "function" ? cb : () => {}; try { ack({ ok: true, ...(fn(d && typeof d === "object" ? d : {}) || {}) }); } catch (e) { if (!e.soft) console.error(`[${ev}]`, e); ack({ ok: false, error: e.soft ? e.message : "That didn't work. Try again." }); } });
  on("share:start", ({ sound, video }) => {
    if (!parties.has(p.id) || !mayJoin(p, me)) throw fail("This room has ended."); if (!mayControl(p, me)) throw fail("Only the person who started the room can do that."); const m = p.mirror; if (m && m.by !== me) throw fail("Someone else is already sharing."); if (m?.native && m.sid !== socket.id) io.to(m.sid).emit("share:end", { id: p.id });
    clearTimeout(p.empty); if (!p.people.has(me)) p.people.set(me, new Set()); p.people.get(me).add(socket.id); socket.join(`p:${p.id}`); hush(p);
    p.mirror = { by: me, sid: socket.id, sound: Boolean(sound), video: Boolean(video), native: true }; send(p); return { ice: calls.iceServers(me), name: p.name };
  });
  on("share:signal", ({ to, data }) => { if (p.mirror?.sid !== socket.id || ![...p.people.values()].some(s => s.has(to))) return; if (JSON.stringify(data || null).length > 200000) throw fail("That didn't work."); io.to(to).emit("party:signal", { id: p.id, from: socket.id, data }); });
  on("share:stop", () => { leave(p, me, socket.id); });
  socket.on("disconnect", () => leave(p, me, socket.id, true));
}

// ---- Files from a phone. They come in small pieces, so a dropped connection only repeats the last piece.
const held = () => { let n = 0; for (const f of files.values()) n += f.size; for (const u of uploads.values()) n += u.size; return n; };
function cancel(k) { const u = uploads.get(k); if (!u) return; uploads.delete(k); u.child?.kill("SIGKILL"); fs.rm(u.path, { force: true }, () => {}); }
setInterval(() => { for (const [k, u] of uploads) if (!u.busy && Date.now() - u.seen > IDLE_UPLOAD) cancel(k); }, 5 * 60e3).unref();
async function begin(me, id, { name, size }) {
  const p = get(id, me); if (!p.people.has(me)) throw fail("Join the room first."); const n = Number(size); if (!(n > 0)) throw fail("That file is empty.");
  if (n > MAX_FILE) throw fail(`Files can be up to ${MAX_FILE / 1024 ** 3} GB.`, 413); if (p.list.length >= MAX_LIST) throw fail("The list is full. Remove something first.");
  for (const [k, u] of uploads) if (u.by === me && !u.busy) cancel(k); if ([...uploads.values()].some(u => u.by === me)) throw fail("Your last file is still being prepared. Wait a moment.");
  if (held() + n > MAX_ALL) throw fail("The rooms are full right now. Try again when another room has ended.", 507); await require("./space").room(true, n * 1.2);
  const k = rid(16), file = path.join(DIR, `${k}.part`); await fs.promises.writeFile(file, "", { mode: 0o600 });
  uploads.set(k, { path: file, party: p.id, by: me, size: n, got: 0, seen: Date.now(), name: String(name || "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120) || "From my phone" }); return { up: k, chunk: CHUNK };
}
async function piece(req, me, k) {
  const shut = e => { req.res?.set("connection", "close"); return e; }, u = uploads.get(k); if (!u || u.by !== me) throw shut(fail("That upload was stopped.", 404));
  const at = Number(req.query.at), len = Number(req.headers["content-length"]); u.seen = Date.now(); if (u.busy || at !== u.got) { req.resume(); return { got: u.got }; }
  const room = Math.min(CHUNK, u.size - u.got); if (len > room) throw shut(fail("That piece is too big.", 413)); u.busy = true; let n = 0;
  try { await pipeline(req, new Transform({ transform(c, _, cb) { n += c.length; cb(n > room ? shut(fail("That piece is too big.", 413)) : null, c); } }), fs.createWriteStream(u.path, { flags: "r+", start: at })); u.got += n; } finally { u.busy = false; }
  if (!uploads.has(k)) { fs.rm(u.path, { force: true }, () => {}); throw fail("This room has ended.", 404); }
  if (u.got < u.size) return { got: u.got }; u.busy = true; finish(k, u).catch(e => { if (!e.soft) console.error("[rooms]", e.message); if (uploads.has(k)) { cancel(k); io?.to(`u:${me}`).emit("party:file", { up: k, error: e.soft ? e.message : "That file couldn't be prepared. Try an MP4 or MP3." }); } });
  return { got: u.got, done: true };
}
const run = (u, args) => new Promise((ok, no) => { const c = spawn("nice", ["-n", "10", ffmpegPath, ...args]); u.child = c; let t = ""; c.stderr.on("data", d => { if (t.length < 60000) t += d; }); c.on("error", no); c.on("close", code => ok({ code, text: t })); });
const isMedia = b => /^(ftyp|moov|mdat|wide|free|skip)$/.test(b.toString("latin1", 4, 8)) || b.readUInt32BE(0) === 0x1a45dfa3 || /^(ID3|OggS|fLaC)/.test(b.toString("latin1", 0, 4)) || (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
// Looks inside the file, and repacks it when phones can play what's in it but not the wrapping (MKV, mostly).
async function finish(k, u) {
  const fd = await fs.promises.open(u.path), head = Buffer.alloc(16); await fd.read(head, 0, 16, 0); await fd.close(); const no = () => fail("Phones can't play this kind of file. Try an MP4 video or an MP3 song."); if (!isMedia(head)) throw no(); if (!ffmpegPath) throw fail("Files from phones aren't set up on the server.");
  const only = ["-hide_banner", "-nostdin", "-protocol_whitelist", "file"], t = (await run(u, [...only, "-i", u.path])).text, wrap = /Input #0, ([\w,]+), from/.exec(t)?.[1] || "", dur = /Duration: (\d+):(\d+):([\d.]+)/.exec(t);
  const pics = /^\s*Stream #.*Video: .*$/gm, v = (t.match(pics) || []).filter(l => !/attached pic/.test(l)).map(l => /Video: (\w+)/.exec(l)[1])[0] || null, a = /Audio: (\w+)/.exec(t)?.[1] || null;
  if (!v && !a) throw no(); const AUD = /^(aac|mp3|opus|vorbis|flac|alac|pcm_\w+)$/; let type, file = u.path;
  const mp4 = /\bmp4\b/.test(wrap), webm = /\bwebm\b/.test(wrap);
  if (v) {
    if (!/^(h264|hevc|vp8|vp9|av1)$/.test(v)) throw no(); const soundOk = !a || /^(aac|mp3|opus|vorbis|flac)$/.test(a);
    if (mp4 && soundOk) type = "video/mp4"; else if (webm && /^(vp8|vp9|av1)$/.test(v) && (!a || /^(opus|vorbis)$/.test(a))) type = "video/webm";
    else if (/^(h264|hevc)$/.test(v)) {
      file = path.join(DIR, `${k}.mp4`); const r = await run(u, [...only, "-v", "error", "-y", "-i", u.path, "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", ...(v === "hevc" ? ["-tag:v", "hvc1"] : []), ...(a === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-ac", "2", "-b:a", "160k"]), "-sn", "-dn", "-movflags", "+faststart", "-f", "mp4", file]);
      if (r.code !== 0) { fs.rm(file, { force: true }, () => {}); throw no(); } type = "video/mp4"; fs.rm(u.path, { force: true }, () => {});
    } else throw no();
  } else { if (!AUD.test(a)) throw no(); type = mp4 ? "audio/mp4" : webm ? "audio/webm" : /\bmp3\b/.test(wrap) ? "audio/mpeg" : /\bogg\b/.test(wrap) ? "audio/ogg" : /\bflac\b/.test(wrap) ? "audio/flac" : /\bwav\b/.test(wrap) ? "audio/wav" : /\baac\b/.test(wrap) ? "audio/aac" : null; if (!type) throw no(); }
  const p = parties.get(u.party); if (!p || !uploads.has(k)) { fs.rm(file, { force: true }, () => {}); return; }
  const size = (await fs.promises.stat(file)).size, seconds = dur ? dur[1] * 3600 + dur[2] * 60 + Number(dur[3]) : null, token = rid(20); uploads.delete(k); files.set(token, { path: file, type, size, party: p.id });
  const rate = seconds ? (size * 8) / seconds / 1e6 : 0, note = v === "hevc" ? "May not play on some Android phones" : rate > 8 ? "Large video. It may pause on slow internet" : null;
  append(p, { id: rid(6), src: "file", token, url: `/room-files/${token}`, video: Boolean(v), title: u.name, sub: soc.active(u.by)?.name.split(" ")[0] + "'s phone", thumb: null, note, duration: seconds, by: u.by }); io?.to(`u:${u.by}`).emit("party:file", { up: k, ok: true });
}
// A player can't send a sign-in with its request, so each file has a long random address that stops working when the room ends.
function serve(req, res) { const f = files.get(String(req.params.token)); if (!f) return res.status(404).end(); res.type(f.type); res.sendFile(f.path, { cacheControl: false, headers: { "Cache-Control": "private, no-store" } }, e => { if (e && !res.headersSent) res.status(404).end(); }); }
module.exports = { ticket, redeem, attachShare, attach, begin, piece, serve, recheck, listFor, stop: (me, k) => { if (uploads.get(k)?.by === me) cancel(k); }, DIR, parties, files };
