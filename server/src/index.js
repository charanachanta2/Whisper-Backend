const http = require("http"), path = require("path"), fs = require("fs");
const express = require("express"), cors = require("cors"), compression = require("compression");
const config = require("./config"), db = require("./db"), state = require("./state"), messages = require("./messages"), notify = require("./notify"), invites = require("./invites"), storage = require("./storage");
const { migrate } = require("./migrate"), { makeAvatarThumb } = require("./media");

async function start() {
  await db.connect();
  await migrate();
  await state.load(); await messages.init();

  const app = express();
  app.set("trust proxy", "loopback"); app.disable("x-powered-by");
  const r2 = (() => { try { return new URL(process.env.R2_PUBLIC_URL).origin; } catch (_) { return ""; } })();
  app.use((req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY", "Permissions-Policy": "camera=(self), microphone=(self)",
      "Content-Security-Policy": `default-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com https://www.youtube-nocookie.com; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: data: blob:; connect-src 'self' ws: wss: ${r2}; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'` });
    next();
  });
  app.use(compression());
  if (config.origins.length) app.use(cors({ origin: config.origins }));
  const server = http.createServer(app);
  const io = require("./realtime").start(server);
  await notify.init(io);
  const uploads = require("./uploads");

  app.get("/health", (req, res) => res.json({ ok: true, version: 2, media: storage.enabled ? "r2" : "disk", email: invites.mailReady(), calls: config.turn.host ? "relay" : "direct-only" }));
  const sendAvatar = thumb => async (req, res, next) => {
    try {
      const d = await db.col("avatars").findOne({ _id: String(req.params.id) }); if (!d?.data) return res.status(404).end();
      let body = Buffer.from((thumb && d.thumb ? d.thumb : d.data).buffer);
      let type = d.mime || "image/jpeg";
      if (thumb && !d.thumb) { const t = await makeAvatarThumb(body); if (t) { body = t; type = "image/webp"; } }
      res.set({ "Content-Type": /^image\/(webp|png|jpeg|gif)$/.test(type) ? type : "application/octet-stream", "Cache-Control": "public, max-age=604800, immutable" }).send(body);
    } catch (e) { next(e); }
  };
  app.get("/avatars/:id", sendAvatar(false)); app.get("/avatars/:id/thumb", sendAvatar(true));
  app.get("/uploads/:file", (req, res) => {
    const name = path.basename(req.params.file); if (!/^[\w-]+\.(jpe?g|png|webp|gif|hei[cf]|mp4|mov|m4v|webm|weba|m4a|mp3|ogg|wav|aac|mkv|3gp|avi|mpe?g)$/i.test(name)) return res.status(404).end();
    const small = uploads.videos.isVideoFile(name) && uploads.videos.compressedFor(name);
    if (small) res.type("video/mp4"); else if (name.endsWith(".weba")) res.type("audio/webm");
    res.sendFile(small || path.join(uploads.DIR, name), { maxAge: uploads.videos.isPending(name) ? 0 : "365d", immutable: !uploads.videos.isPending(name) }, e => { if (e && !res.headersSent) res.status(404).end(); });
  });
  // Lets the Android app show Hush full screen, without an address bar. The fingerprint is public; the key itself isn't here.
  app.get("/.well-known/assetlinks.json", (req, res) => res.json([{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "org.duckdns.hushappchat", sha256_cert_fingerprints: ["21:0D:6F:D0:41:66:81:B8:17:A9:A8:49:63:AE:74:9C:1B:0C:B4:B1:EE:13:74:79:69:B8:24:AB:AB:DF:6B:59"] } }]));
  app.get("/room-files/:token", require("./party").serve);
  app.use("/api", require("./routes")(io));

  // The app itself. Files with a hash in their name never change, so they're cached for good.
  const index = path.join(config.webDir, "index.html");
  if (fs.existsSync(index)) {
    app.use("/assets", express.static(path.join(config.webDir, "assets"), { maxAge: "365d", immutable: true, fallthrough: false }));
    app.use(express.static(config.webDir, { index: false, maxAge: "1h", setHeaders: (res, f) => { if (/sw\.js$|\.webmanifest$/.test(f)) res.set("Cache-Control", "no-cache"); } }));
    app.get(/.*/, (req, res) => res.set("Cache-Control", "no-cache").sendFile(index));
  } else app.get("/", (req, res) => res.json({ service: "hush", status: "online" }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode || 500; if (status >= 500 && status !== 502 && status !== 503 && status !== 507) console.error(err);
    res.status(status).json({ error: err.type === "entity.too.large" ? "That's too large." : status === 500 ? "Something went wrong on the server. Try again." : err.message });
  });

  server.requestTimeout = 10 * 60e3; // large videos on slow connections
  await new Promise((ok, no) => server.once("error", no).listen(config.port, config.host, ok));
  uploads.videos.resumePending(); require("./space").start();
  console.log(`Hush is running on port ${server.address().port}`);
  invites.sendFirstAdminLink([...state.S.users.values()].some(u => u.canInvite)).catch(e => console.error("[admin] could not email the admin link:", e.message));
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; io.close(); await state.flushAll(); await db.close(); };
  return { server, io, stop };
}
module.exports = { start };
if (require.main === module) start().then(({ stop }) => { for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => stop().finally(() => process.exit(0))); }).catch(e => { console.error("Hush could not start:", e.message); process.exit(1); });
