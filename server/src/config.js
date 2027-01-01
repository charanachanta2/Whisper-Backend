require("dotenv").config();
const e = process.env;
const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);
const path = require("path");

const config = {
  port: num(e.PORT, 3000),
  host: e.HOST || "0.0.0.0",
  mongoUri: e.MONGODB_URI || "",
  mongoDb: e.MONGODB_DB || "music_chat",
  sessionSecret: e.ADMIN_SESSION_SECRET || "",
  inviteSecret: e.INVITE_SECRET || "",
  // Public address of the app, e.g. https://hush.example.com (used in emails).
  publicUrl: String(e.PUBLIC_URL || e.PUBLIC_BASE_URL || "http://localhost:3000").replace(/\/+$/, ""),
  // Extra web origins allowed to use the API (comma separated). Empty = same origin only.
  origins: String(e.CLIENT_ORIGIN || "").split(",").map(s => s.trim()).filter(s => s && s !== "*"),
  webDir: e.WEB_DIR || path.join(__dirname, "..", "public"),
  dataDir: e.DATA_DIR || path.join(__dirname, "..", "data"),
  mail: { host: e.SMTP_HOST || "smtp.gmail.com", port: num(e.SMTP_PORT, 465), user: e.SMTP_USER || "", pass: String(e.SMTP_PASS || "").replace(/\s+/g, ""), from: e.MAIL_FROM || "" },
  adminEmail: String(e.ADMIN_EMAIL || "").trim().toLowerCase(),
  turn: { host: e.TURN_HOST || "", secret: e.TURN_SECRET || "" },
  flushMs: num(e.STATE_FLUSH_MS, 200),
};

const weak = [];
if (config.sessionSecret.length < 16) weak.push("ADMIN_SESSION_SECRET");
if (config.inviteSecret.length < 16) weak.push("INVITE_SECRET");
if (weak.length) {
  // A guessable secret lets anyone sign in as anyone, so never start with one.
  console.error(`[config] ${weak.join(" and ")} must be set to a long random value (16+ characters).`);
  process.exit(1);
}
if (!config.mongoUri) { console.error("[config] MONGODB_URI is not set."); process.exit(1); }
module.exports = config;
