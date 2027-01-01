const crypto = require("crypto");
const config = require("./config");
const { S } = require("./state");
const id = (p = "") => p + crypto.randomBytes(12).toString("hex");
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? no(e) : ok(k))));
async function hashPassword(pw) { const salt = crypto.randomBytes(16).toString("hex"); return { salt, passwordHash: (await scrypt(pw, salt)).toString("hex") }; }
async function checkPassword(pw, user) { const a = await scrypt(pw, user ? user.salt : "none"); const b = Buffer.from(String(user?.passwordHash || ""), "hex"); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const mac = body => crypto.createHmac("sha256", config.sessionSecret).update(body).digest("base64url");
// Same format as version 1, so people stay signed in. `v` goes up when a password changes, which ends older sessions.
function sign(user) { const body = Buffer.from(JSON.stringify({ userId: user.id, v: user.tokenVersion || 0, exp: Date.now() + 60 * 864e5 })).toString("base64url"); return `${body}.${mac(body)}`; }
function userFor(token) {
  try {
    const [body, sig] = String(token || "").split("."); const want = mac(body);
    if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
    const d = JSON.parse(Buffer.from(body, "base64url").toString());
    const u = S.users.get(d.userId);
    return d.exp > Date.now() && u && u.active !== false && (d.v || 0) === (u.tokenVersion || 0) ? u : null;
  } catch (_) { return null; }
}
function requireUser(req, res, next) { const u = userFor(String(req.headers.authorization || "").replace(/^Bearer\s+/i, "")); if (!u) return res.status(401).json({ error: "Please sign in again." }); req.user = u; next(); }
function requireInviter(req, res, next) { if (!req.user.canInvite) return res.status(403).json({ error: "Only the Hush admin can manage invitations." }); next(); }
// Simple in-memory limiter for sign-in, sign-up and email sending.
function limiter(max, ms) {
  const hits = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.until < t) hits.delete(k); }, ms).unref();
  return key => { const t = Date.now(); let h = hits.get(key); if (!h || h.until < t) hits.set(key, (h = { n: 0, until: t + ms })); return ++h.n <= max; };
}
module.exports = { id, hashPassword, checkPassword, sign, userFor, requireUser, requireInviter, limiter };
