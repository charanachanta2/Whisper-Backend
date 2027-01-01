// Uploads are sent as plain bytes straight to disk (no base64, which made files a third bigger and froze the old server).
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { pipeline } = require("stream/promises"), { Transform } = require("stream");
const config = require("./config"), storage = require("./storage");
const { optimizeImage, createVideoCompressor } = require("./media");
const DIR = path.join(config.dataDir, "uploads"), TMP = path.join(config.dataDir, "tmp");
fs.mkdirSync(DIR, { recursive: true }); fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
const MAX = 30 * 1024 * 1024;
// The extension always comes from this list, never from the sender, so an upload can't pose as a web page.
const TYPES = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "image/heic": ".heic", "image/heif": ".heif", "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "audio/webm": ".weba", "audio/mp4": ".m4a", "audio/mpeg": ".mp3", "audio/ogg": ".ogg", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/aac": ".aac", "audio/x-m4a": ".m4a" };
const keys = new Map();
const videos = storage.enabled
  ? createVideoCompressor(TMP, { remote: { upload: async (name, file) => { const key = keys.get(name); keys.delete(name); if (key && !storage.isDeleted(key)) await storage.put(key, fs.createReadStream(file), "video/mp4", undefined, fs.statSync(file).size); } } })
  : createVideoCompressor(DIR);

async function receive(req, userId) {
  const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase(), ext = TYPES[mime];
  if (!ext) throw Object.assign(new Error("That file type isn't supported."), { status: 415 });
  // Too big: say so before reading it, and drop the connection so the unread rest can't spill into the next request.
  const tooBig = () => { req.res?.set("connection", "close"); return Object.assign(new Error("Videos and files can be up to 30 MB."), { status: 413 }); };
  if (Number(req.headers["content-length"]) > MAX) throw tooBig();
  try { await require("./space").room(); } catch (e) { req.res?.set("connection", "close"); throw e; }
  const stem = `${Date.now()}-${crypto.randomBytes(12).toString("hex")}`, tmp = path.join(TMP, `${stem}.part`);
  let size = 0;
  const cap = new Transform({ transform(c, _, cb) { size += c.length; cb(size > MAX ? tooBig() : null, c); } });
  try {
    await pipeline(req, cap, fs.createWriteStream(tmp));
    if (!size) throw Object.assign(new Error("That file is empty."), { status: 400 });
    let name = stem + ext, type = mime, width = null, height = null, thumb = null, body = null;
    if (mime.startsWith("image/")) {
      const o = await optimizeImage(await fs.promises.readFile(tmp), mime);
      if (o) { body = o.buffer; type = o.mimeType; name = stem + (o.ext || ext); ({ width, height, thumb } = o); size = body.length; }
      else if (mime !== "image/gif") throw Object.assign(new Error("That photo couldn't be read."), { status: 415 });
    }
    const isVideo = mime.startsWith("video/");
    if (storage.enabled) {
      const dir = `uploads/${userId}/`;
      const url = await storage.put(dir + name, body || fs.createReadStream(tmp), type, isVideo ? "public, max-age=3600" : undefined, size);
      const thumbUrl = thumb ? await storage.put(`${dir}${stem}-t.webp`, thumb, "image/webp") : null;
      if (isVideo && videos.available) { keys.set(name, dir + name); await fs.promises.rename(tmp, path.join(TMP, name)); videos.enqueue(name); }
      return { url, thumbUrl, mime: type, width, height, size };
    }
    if (body) await fs.promises.writeFile(path.join(DIR, name), body); else await fs.promises.rename(tmp, path.join(DIR, name));
    if (thumb) await fs.promises.writeFile(path.join(DIR, `${stem}-t.webp`), thumb);
    await fs.promises.writeFile(path.join(DIR, `${stem}.owner`), userId);
    if (isVideo) videos.enqueue(name);
    return { url: `/uploads/${name}`, thumbUrl: thumb ? `/uploads/${stem}-t.webp` : null, mime: type, width, height, size };
  } finally { fs.rm(tmp, { force: true }, () => {}); }
}
// Deletes a file only if `userId` uploaded it.
storage.releaseFiles = (userId, media) => {
  if (!media) return;
  if (storage.enabled) { const own = `uploads/${userId}/`; storage.remove([media.url, media.thumbUrl].map(storage.keyFromUrl).filter(k => k?.startsWith(own))).catch(() => {}); return; }
  const m = String(media.url || "").match(/^\/uploads\/(\d+-[0-9a-f]+)\.\w+$/); if (!m) return;
  fs.readFile(path.join(DIR, `${m[1]}.owner`), "utf8", (e, owner) => { if (e || owner !== userId) return; fs.readdir(DIR, (e2, list) => (list || []).filter(f => f.startsWith(m[1])).forEach(f => fs.rm(path.join(DIR, f), { force: true }, () => {}))); });
};
module.exports = { receive, videos, DIR };
