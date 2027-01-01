// The secret safe: up to 100 MB of pictures per person. It opens by typing username.secret in People.
// Pictures here never get a public address. Every one is sent only after checking who is asking.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const config = require("./config"), { col } = require("./db"), { touch, userByName, S } = require("./state"), soc = require("./social"), { optimizeImage } = require("./media");
const DIR = path.join(config.dataDir, "safe"), LIMIT = (Number(process.env.SAFE_LIMIT_MB) || 100) * 1024 ** 2, MAX_FILE = 30 * 1024 ** 2;
const TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"];
fs.mkdirSync(DIR, { recursive: true });
const fail = (m, status) => Object.assign(new Error(m), { status });
const sharedWith = u => (u.safeWith || []).filter(x => soc.active(x) && soc.connected(u.id, x));
const mayOpen = (me, owner) => Boolean(owner && owner.active !== false && (owner.id === me || sharedWith(owner).includes(me)));
const list = owner => col("safe").find({ owner }).sort({ createdAt: -1 }).toArray();
const used = async owner => (await col("safe").aggregate([{ $match: { owner } }, { $group: { _id: null, n: { $sum: "$size" } } }]).toArray())[0]?.n || 0;
const item = d => ({ id: d._id, width: d.width, height: d.height, size: d.size, createdAt: d.createdAt });
const file = (id, thumb) => path.join(DIR, id + (thumb ? "-t" : "") + ".webp");

// The answer is the same whether the name doesn't exist, has no safe, or isn't shared with you.
async function open(me, name) {
  const m = /^@?([a-z0-9_.]{3,30})\.secret$/.exec(String(name || "").trim().toLowerCase()), owner = m && userByName(m[1]);
  if (!mayOpen(me, owner)) throw fail("Nobody by that name.", 404);
  const items = await list(owner.id), mine = owner.id === me;
  return { owner: soc.person(owner), mine, items: items.map(item), ...(mine ? { used: items.reduce((n, d) => n + d.size, 0), limit: LIMIT, shared: sharedWith(owner) } : {}) };
}
// One at a time per person, so two uploads at once can't slip past the limit together.
const lines = new Map();
function inLine(owner, fn) { const p = (lines.get(owner) || Promise.resolve()).then(fn, fn), end = p.catch(() => {}); lines.set(owner, end); end.then(() => lines.get(owner) === end && lines.delete(owner)); return p; }
async function add(req, owner) {
  const shut = e => { req.res?.set("connection", "close"); return e; }, mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (!TYPES.includes(mime)) throw shut(fail("The safe only keeps pictures.", 415));
  if (Number(req.headers["content-length"]) > MAX_FILE) throw shut(fail("Pictures can be up to 30 MB.", 413));
  const parts = []; let n = 0; for await (const c of req) { n += c.length; if (n > MAX_FILE) throw shut(fail("Pictures can be up to 30 MB.", 413)); parts.push(c); }
  const raw = Buffer.concat(parts), o = await optimizeImage(raw, mime);
  if (!o && !(mime === "image/gif" && /^GIF8[79]a/.test(raw.toString("latin1", 0, 6)))) throw fail("That picture couldn't be read.", 415);
  const body = o ? o.buffer : raw, size = body.length + (o?.thumb?.length || 0);
  return inLine(owner, async () => {
    await require("./space").room(true); const now = await used(owner);
    if (now + size > LIMIT) throw fail("Your safe is full. Delete some pictures to add more.", 413);
    const id = crypto.randomBytes(16).toString("hex"), doc = { _id: id, owner, mime: o ? o.mimeType : mime, width: o?.width || null, height: o?.height || null, thumb: Boolean(o?.thumb), size, createdAt: new Date() };
    try { await fs.promises.writeFile(file(id), body, { mode: 0o600 }); if (o?.thumb) await fs.promises.writeFile(file(id, true), o.thumb, { mode: 0o600 }); await col("safe").insertOne(doc); }
    catch (e) { for (const t of [false, true]) fs.rm(file(id, t), { force: true }, () => {}); throw e; }
    return { item: item(doc), used: now + size };
  });
}
async function find(id) { return typeof id === "string" && /^[0-9a-f]{32}$/.test(id) ? col("safe").findOne({ _id: id }) : null; }
async function send(req, res) {
  const d = await find(req.params.id); if (!d || !mayOpen(req.user.id, S.users.get(d.owner))) throw fail("This picture isn't available.", 404);
  const body = await fs.promises.readFile(file(d._id, Boolean(req.query.small) && d.thumb)).catch(() => { throw fail("This picture isn't available.", 404); });
  res.set({ "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" }).type(req.query.small && d.thumb ? "image/webp" : d.mime).send(body);
}
async function drop(me, id) {
  const d = await find(id); if (!d || d.owner !== me) throw fail("This picture isn't available.", 404);
  await col("safe").deleteOne({ _id: d._id }); for (const t of [false, true]) await fs.promises.rm(file(d._id, t), { force: true }); return { used: await used(me) };
}
function share(u, ids) { u.safeWith = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(x => x !== u.id && soc.active(x) && soc.connected(u.id, x)).slice(0, 500); touch("users", u); return { shared: u.safeWith }; }
// Once two people stop following each other, following again doesn't quietly bring the safe back.
function unshare(a, b) { for (const [x, y] of [[a, b], [b, a]]) { const u = S.users.get(x); if (u?.safeWith?.includes(y)) { u.safeWith = u.safeWith.filter(i => i !== y); touch("users", u); } } }
module.exports = { open, add, send, drop, share, unshare, DIR, LIMIT };
