const webpush = require("web-push");
const { S, put, touch, remove, notesOf, subsOf } = require("./state");
const { col } = require("./db");
const { id } = require("./auth");
const config = require("./config");
let io = null, publicKey = null;
const visible = new Map(); // userId -> Set of socket ids that are on screen

// Push keys are made once and kept in the database, so there's nothing to set up.
async function init(server) {
  io = server;
  let keys = process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY ? { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY } : null;
  if (!keys) {
    await col("meta").updateOne({ _id: "vapid" }, { $setOnInsert: webpush.generateVAPIDKeys() }, { upsert: true });
    keys = await col("meta").findOne({ _id: "vapid" });
  }
  const subject = process.env.VAPID_SUBJECT || (config.publicUrl.startsWith("https://") ? config.publicUrl : "mailto:admin@example.com");
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey); publicKey = keys.publicKey;
  setInterval(sweep, 6 * 3600e3).unref(); sweep();
}
// The bell list keeps one week, so it never piles up in the database.
function sweep() { const cut = new Date(Date.now() - 7 * 864e5).toISOString(); for (const n of S.notifications.values()) if (n.createdAt < cut) remove("notifications", n.id); }
function setVisible(userId, sid, on) { let s = visible.get(userId); if (!s) visible.set(userId, (s = new Set())); on ? s.add(sid) : s.delete(sid); }
const isVisible = u => Boolean(visible.get(u)?.size);

async function push(userIds, build, { ttl = 86400 } = {}) {
  const jobs = [];
  for (const uid of userIds) for (const sub of subsOf(uid)) jobs.push(webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(build(uid)), { TTL: ttl, urgency: "high", timeout: 10000 }).catch(e => { if (e.statusCode === 404 || e.statusCode === 410) remove("pushSubs", sub.id); else console.error("[push]", e.statusCode || e.message); }));
  await Promise.all(jobs);
}
// What the phone shows. With Private alerts on, neither who nor what (storage warnings for the admin stay readable).
const alertFor = (u, data) => S.users.get(u)?.settings?.privateAlerts && data.kind !== "storage" ? { title: "Hush", body: "New activity", tag: "activity", kind: "activity" } : { title: data.title, body: data.body, tag: data.tag, kind: data.kind, actorId: data.actorId, postId: data.postId };
// Activity (follows, likes, comments, mentions): kept in the bell list.
function activity(userIds, data) {
  const now = new Date().toISOString();
  for (const userId of new Set(userIds)) {
    const same = notesOf(userId).find(n => n.tag && n.tag === data.tag);
    const n = same ? Object.assign(same, data, { read: false, createdAt: now }) : { id: id("ntf_"), userId, ...data, read: false, createdAt: now };
    same ? touch("notifications", n) : put("notifications", n);
    const mine = notesOf(userId); if (mine.length > 200) mine.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, mine.length - 200).forEach(x => remove("notifications", x.id));
    io?.to(`u:${userId}`).emit("notify", n);
  }
  push([...new Set(userIds)].filter(u => !isVisible(u)), u => alertFor(u, data));
}
function preview(m) {
  if (m.type === "text") return m.text.slice(0, 140);
  if (m.type === "share") return m.text ? m.text.slice(0, 140) : `Shared a ${m.share.kind}`;
  return { image: "Sent a photo", video: "Sent a video", audio: "Sent a voice message", music: `Shared ${m.music?.title || "a song"}`, call: "Call" }[m.type] || "Sent a file";
}
module.exports = { init, setVisible, isVisible, sweep, push, activity, alertFor, preview, key: () => publicKey };
