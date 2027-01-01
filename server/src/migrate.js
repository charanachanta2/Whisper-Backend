// One-time move from version 1, which kept everything in a single "app_state"
// document. The old document is only read, never changed, so version 1 still
// works if you need to go back.
const { col } = require("./db");
const config = require("./config");

// Version 1 stored full links to its own files; version 2 uses links relative to the app.
const rel = (u) => {
  if (typeof u !== "string") return u || null;
  const r2 = String(process.env.R2_PUBLIC_URL || "").replace(/\/+$/, "");
  if (r2 && u.startsWith(r2 + "/")) return u;
  const m = u.match(/^https?:\/\/[^/]+(\/uploads\/[^/]+|\/avatars\/[^/?]+(?:\?.*)?)$/);
  return m ? m[1] : u;
};
const kindOf = (mime = "") => (mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file");
const media = (m) => (m && m.url ? { ...m, url: rel(m.url), thumbUrl: rel(m.thumbUrl) } : null);
const iso = (v) => Date.parse(v) || 0;

function message(m, ts, seen) {
  const out = { id: m.id, roomId: m.roomId, userId: m.userId, userName: m.userName || "", type: m.type || "text", text: m.text || "", reactions: (m.reactions || []).map(r => ({ userId: r.userId, emoji: r.emoji })), ts, createdAt: m.createdAt || new Date(ts).toISOString() };
  if (m.editedAt) out.editedAt = m.editedAt;
  if (m.type === "music") out.music = { url: m.url, title: m.title || "", artist: m.artist || "", artworkUrl: m.thumbnail || null };
  else if (m.uri) { out.type = kindOf(m.mimeType); out.media = { url: rel(m.uri), thumbUrl: rel(m.thumbUrl), mime: m.mimeType || "", width: m.width || null, height: m.height || null, name: m.fileName || null, size: m.size || 0 }; }
  else out.type = "text";
  if (m.replyTo) { const t = m.replyTo.type; out.replyTo = { id: m.replyTo.id, userId: m.replyTo.userId, userName: m.replyTo.userName, type: t === "deleted" || t === "music" || t === "text" ? t : kindOf(m.replyTo.mimeType || ""), text: m.replyTo.text || "" }; }
  return out;
}

async function migrate() {
  const meta = col("meta");
  if (await meta.findOne({ _id: "migrated_v2" })) return false;
  const old = await col("app_state").findOne({ _id: "state" });
  if (!old) { await meta.insertOne({ _id: "migrated_v2", at: new Date(), from: "empty" }); return false; }
  console.log("[migrate] moving version 1 data to the new layout...");
  const users = (old.users || []).map(u => ({ ...u, avatarUrl: rel(u.avatarUrl) }));
  const usable = new Set(users.map(u => u.id));

  const follows = new Map();
  const follow = (a, b, at) => { if (a !== b && usable.has(a) && usable.has(b)) follows.set(`${a}>${b}`, { id: `${a}>${b}`, a, b, createdAt: at || new Date().toISOString() }); };
  for (const r of old.friendRequests || []) {
    if (r.migrated || r.status === "declined") continue;
    follow(r.fromUserId, r.toUserId, r.createdAt); if (r.status === "accepted") follow(r.toUserId, r.fromUserId, r.createdAt);
  }
  for (const f of old.follows || []) follow(f.followerId, f.followeeId, f.createdAt);

  let last = 0; const messages = [], byRoom = new Map();
  for (const m of [...(old.messages || [])].sort((a, b) => iso(a.createdAt) - iso(b.createdAt))) {
    last = Math.max(iso(m.createdAt), last + 1);
    const x = message(m, last); messages.push(x);
    if (!byRoom.has(x.roomId)) byRoom.set(x.roomId, []); byRoom.get(x.roomId).push(x);
  }
  const now = Date.now();
  const rooms = (old.rooms || []).map(r => {
    const list = byRoom.get(r.id) || [], l = list[list.length - 1];
    const all = v => Object.fromEntries(r.members.map(u => [u, v]));
    return {
      id: r.id, name: r.name, direct: Boolean(r.directKey), key: r.directKey || null, members: r.members, ownerId: r.members[0],
      background: String(r.background || "").startsWith("image:") ? "image:" + rel(r.background.slice(6)) : r.background || null,
      last: l ? { id: l.id, type: l.type, text: l.text.slice(0, 140), userId: l.userId, userName: l.userName, ts: l.ts } : null,
      reads: all(now), delivered: all(now), unread: {}, score: r.directKey ? list.length : 0,
      cleared: Object.fromEntries(Object.entries(r.clearedAt || {}).map(([k, v]) => [k, iso(v)])), hidden: r.hidden || {}, createdAt: r.createdAt,
    };
  });
  const posts = (old.posts || []).map(p => ({ ...p, media: media(p.media) }));
  const stories = (old.stories || []).map(s => ({ ...s, media: media(s.media) }));
  const notifications = (old.notifications || []).map(({ fromUserId, ...n }) => ({ ...n, actorId: fromUserId || null }));
  const pushSubs = (old.pushSubscriptions || []).map(s => ({ id: require("crypto").createHash("sha256").update(s.endpoint).digest("hex").slice(0, 32), ...s }));
  const invites = (old.invites || []).filter(i => i.hash && !i.used).map(i => ({ id: i.hash, kind: "invite", email: null, createdAt: new Date(), expiresAt: i.expiresAt ? new Date(i.expiresAt) : null, usedBy: null }));

  const save = async (name, docs) => {
    for (let i = 0; i < docs.length; i += 500) await col(name).bulkWrite(docs.slice(i, i + 500).map(d => ({ replaceOne: { filter: { _id: d.id }, replacement: d, upsert: true } })), { ordered: false });
    console.log(`[migrate] ${name}: ${docs.length}`);
  };
  await save("users", users); await save("rooms", rooms); await save("follows", [...follows.values()]); await save("messages", messages);
  await save("posts", posts); await save("stories", stories); await save("notifications", notifications); await save("pushSubs", pushSubs); await save("invites", invites);
  await meta.insertOne({ _id: "migrated_v2", at: new Date(), from: "app_state", messages: messages.length });
  console.log("[migrate] done. The version 1 data was left untouched.");
  return true;
}
module.exports = { migrate };
