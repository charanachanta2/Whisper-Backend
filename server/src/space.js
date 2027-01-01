// How full the server is: the disk with everyone's photos, videos and songs, and the message database.
// Admins are told at 80% and again at 95%. Uploads stop with a clear message before the disk is so full that the server itself would break.
const fs = require("fs"), path = require("path");
const config = require("./config"), db = require("./db"), storage = require("./storage"), { S } = require("./state"), notify = require("./notify");
const GB = 1024 ** 3, KEEP_FREE = (Number(process.env.DISK_KEEP_FREE_MB) || 1024) * 1024 ** 2, DB_LIMIT = (Number(process.env.MONGODB_LIMIT_MB) || 512) * 1024 ** 2;
const KIND = { ".jpg": "photos", ".png": "photos", ".webp": "photos", ".gif": "photos", ".heic": "photos", ".heif": "photos", ".mp4": "videos", ".mov": "videos", ".webm": "videos", ".weba": "sounds", ".m4a": "sounds", ".mp3": "sounds", ".ogg": "sounds", ".wav": "sounds", ".aac": "sounds" };
let statfs = () => fs.promises.statfs(config.dataDir);
async function disk() { const s = await statfs(), total = s.blocks * s.bsize, free = s.bavail * s.bsize; return { total, free, used: total - free }; }
async function files() {
  const sum = { photos: 0, videos: 0, sounds: 0, count: 0 };
  const walk = async dir => { for (const f of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) { const p = path.join(dir, f.name); if (f.isDirectory()) { await walk(p); continue; } const k = KIND[path.extname(f.name).toLowerCase()]; if (!k) continue; const st = await fs.promises.stat(p).catch(() => null); if (st) { sum[k] += st.size; if (!/-t\.webp$/.test(f.name)) sum.count++; } } };
  await walk(config.dataDir); return sum;
}
let kept = null;
const counted = async () => { if (!kept || Date.now() - kept.at > 5 * 60e3) kept = { at: Date.now(), value: await files() }; return kept.value; };
const messages = async () => { try { return { used: await db.size(), total: DB_LIMIT }; } catch (e) { console.error("[space] database size:", e.message); return null; } };
const percent = x => Math.min(100, Math.round((x.used / x.total) * 100)), level = p => (p >= 95 ? 95 : p >= 80 ? 80 : 0);
async function report() { const [d, f, m] = await Promise.all([disk(), counted(), messages()]); return { disk: { ...d, percent: percent(d), photos: f.photos, videos: f.videos, sounds: f.sounds, files: f.count, room: Math.max(0, d.free - KEEP_FREE), elsewhere: storage.enabled }, messages: m && { ...m, percent: percent(m) } }; }
const size = n => (n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
// Tells each admin once per level, and again only after it has gone down in between.
async function check() {
  const d = await disk(), m = await messages(), now = { disk: level(percent(d)), messages: m ? level(percent(m)) : 0 }, meta = db.col("meta"), before = (await meta.findOne({ _id: "space" })) || {};
  const admins = [...S.users.values()].filter(u => u.canInvite && u.active !== false).map(u => u.id);
  for (const [k, x, what] of [["disk", d, "Photo and video space"], ["messages", m, "Message space"]]) if (x && admins.length && now[k] > (before[k] || 0)) notify.activity(admins, { kind: "storage", title: "Hush storage", body: `${what} is ${percent(x)}% full. ${size(Math.max(0, x.total - x.used))} left.`, tag: `storage-${k}` });
  if (admins.length && (now.disk !== (before.disk || 0) || now.messages !== (before.messages || 0))) await meta.updateOne({ _id: "space" }, { $set: now }, { upsert: true });
}
async function room(local, need = 0) { if (storage.enabled && !local) return; let d; try { d = await disk(); } catch { return; } if (d.free - need < KEEP_FREE) throw Object.assign(new Error("Hush is out of space for photos and videos. Please tell the person who runs it."), { status: 507 }); }
function start() { const go = () => check().catch(e => console.error("[space]", e.message)); setTimeout(go, 20e3).unref(); setInterval(go, 30 * 60e3).unref(); }
module.exports = { report, check, room, start, _fake: f => { statfs = f || (() => fs.promises.statfs(config.dataDir)); } };
