// Each message is its own MongoDB document. The latest page of every active chat
// is also kept in memory, so opening a chat doesn't wait for the database.
const { col } = require("./db");
const PAGE = 40, KEEP = 120, MAX_ROOMS = 500;
const recent = new Map(); // roomId -> { list: oldest..newest, full: nothing older exists }
let lastTs = 0;
const nextTs = () => (lastTs = Math.max(Date.now(), lastTs + 1)); // strictly increasing, so order never flips
const strip = ({ _id, ...m }) => m;

async function init() { const [m] = await col("messages").find().sort({ ts: -1 }).limit(1).toArray(); if (m) lastTs = m.ts; }
const loading = new Map();
async function hot(roomId) {
  let r = recent.get(roomId);
  if (r) { recent.delete(roomId); recent.set(roomId, r); return r; }
  if (loading.has(roomId)) return loading.get(roomId);
  const job = (async () => {
    const late = []; const entry = { list: null, late };
    loadingEntries.set(roomId, entry);
    try {
      const docs = (await col("messages").find({ roomId }).sort({ ts: -1 }).limit(KEEP).toArray()).map(strip).reverse();
      const have = new Set(docs.map(d => d.id));
      r = { list: [...docs, ...late.filter(m => !have.has(m.id))], full: docs.length < KEEP };
      recent.set(roomId, r);
      if (recent.size > MAX_ROOMS) recent.delete(recent.keys().next().value);
      return r;
    } finally { loading.delete(roomId); loadingEntries.delete(roomId); }
  })();
  loading.set(roomId, job);
  return job;
}
const loadingEntries = new Map();

async function page(roomId, { before = Infinity, since = 0, limit = PAGE } = {}) {
  const r = await hot(roomId);
  const pool = r.list.filter(m => m.ts < before && m.ts > since);
  if (pool.length >= limit || r.full || (r.list[0] && r.list[0].ts <= since)) return { messages: pool.slice(-limit), more: pool.length > limit || (!r.full && r.list[0].ts > since) };
  const q = { roomId, ts: { $gt: since, ...(before === Infinity ? {} : { $lt: before }) } };
  const docs = (await col("messages").find(q).sort({ ts: -1 }).limit(limit + 1).toArray()).map(strip);
  return { messages: docs.slice(0, limit).reverse(), more: docs.length > limit };
}
function remember(m) {
  const r = recent.get(m.roomId);
  if (r) { r.list.push(m); if (r.list.length > KEEP * 2) { r.list.splice(0, r.list.length - KEEP); r.full = false; } }
  else loadingEntries.get(m.roomId)?.late.push(m);
}
function forget(m) { const r = recent.get(m.roomId); if (r) r.list = r.list.filter(x => x.id !== m.id); }
async function save(m) { await col("messages").insertOne({ _id: m.id, ...m }); }
async function get(id, roomId) {
  const r = recent.get(roomId); const hit = r && r.list.find(m => m.id === id);
  if (hit) return hit;
  const d = await col("messages").findOne({ _id: String(id), roomId }); return d && strip(d);
}
async function byClientId(userId, clientId) { const d = await col("messages").findOne({ userId, clientId }); return d && strip(d); }
async function update(m, set) { Object.assign(m, set); await col("messages").updateOne({ _id: m.id }, { $set: set }); }
// Quotes of a message follow its edits and never reveal a deleted one.
async function updateQuotes(roomId, id, replyTo) {
  const r = recent.get(roomId); if (r) for (const m of r.list) if (m.replyTo?.id === id) m.replyTo = replyTo;
  await col("messages").updateMany({ roomId, "replyTo.id": id }, { $set: { replyTo } });
}
async function removeOwn(roomId, userId, ids) {
  const list = (await col("messages").find({ _id: { $in: ids }, roomId, userId }).toArray()).map(strip);
  if (!list.length) return [];
  await col("messages").deleteMany({ _id: { $in: list.map(m => m.id) } });
  list.forEach(forget);
  return list;
}
async function latest(roomId) { const { messages } = await page(roomId, { limit: 1 }); return messages[0] || null; }
module.exports = { init, nextTs, page, remember, forget, save, get, byClientId, update, updateQuotes, removeOwn, latest };
