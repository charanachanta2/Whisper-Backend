const crypto = require("crypto");
const nodemailer = require("nodemailer");
const config = require("./config");
const { col } = require("./db");

const hash = code => crypto.createHmac("sha256", config.inviteSecret).update(String(code || "").trim()).digest("hex");
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newCode = (n = 10) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
const DAY = 864e5;
const mailReady = () => Boolean(config.mail.user && config.mail.pass);
let transport;
const mailer = () => (transport ||= nodemailer.createTransport(process.env.SMTP_TEST_JSON ? { jsonTransport: true } : { host: config.mail.host, port: config.mail.port, secure: config.mail.port === 465, requireTLS: config.mail.port !== 465, auth: { user: config.mail.user, pass: config.mail.pass }, connectionTimeout: 15000 }));
const sent = []; // only used by the tests
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function send(to, subject, lines, button, url, foot) {
  if (!mailReady()) throw Object.assign(new Error("Email isn't set up yet. Add SMTP_USER and SMTP_PASS on the server."), { status: 503 });
  const html = `<div style="background:#0a1012;padding:40px 16px;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif"><div style="max-width:440px;margin:auto;background:#131c1f;border:1px solid #26343a;border-radius:24px;padding:36px;color:#dfe9ea">
<div style="font-size:26px;font-weight:700;color:#fff;margin-bottom:20px">hush</div>${lines.map(l => `<p style="font-size:16px;line-height:1.55;margin:0 0 14px">${esc(l)}</p>`).join("")}
<a href="${esc(url)}" style="display:inline-block;margin:10px 0 18px;padding:14px 26px;border-radius:999px;background:#c9f2e6;color:#08110f;font-weight:700;text-decoration:none">${esc(button)}</a>
<p style="font-size:13px;line-height:1.5;color:#8ea3a7;margin:0">${esc(foot)}</p></div></div>`;
  const info = await mailer().sendMail({ from: config.mail.from || `Hush <${config.mail.user}>`, to, subject, html, text: `${lines.join("\n\n")}\n\n${button}: ${url}\n\n${foot}` });
  if (process.env.SMTP_TEST_JSON) sent.push({ to, subject, url });
  return info;
}
const validEmail = e => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/.test(e) && e.length <= 200;

async function create({ email = null, by = null, kind = "invite", days = 7 }) {
  const code = kind === "admin" ? crypto.randomBytes(24).toString("base64url") : newCode(); const id = hash(code);
  const doc = { _id: id, id, kind, email, createdBy: by, createdAt: new Date(), expiresAt: new Date(Date.now() + days * DAY), usedBy: null, emailedAt: null };
  await col("invites").insertOne(doc);
  return { code, doc };
}
async function emailInvite(email, code, fromName) {
  await send(email, `${fromName} invited you to Hush`, [`${fromName} invited you to Hush, a private place to talk, call and share with people you know.`, `Your invitation code is ${code}.`], "Join Hush", `${config.publicUrl}/?invite=${encodeURIComponent(code)}`, "This invitation works once and expires in 7 days. If you don't know who sent it, you can ignore this email.");
  await col("invites").updateOne({ _id: hash(code) }, { $set: { emailedAt: new Date() } });
}
async function emailAdmin(to) {
  const { code, doc } = await create({ email: to, kind: "admin", days: 3 });
  try {
    await send(to, "Your Hush admin link", ["Your Hush server is running.", "Open the link below and sign in, or create your account. That account can then send and cancel invitations from Settings. It gets no other admin powers: it can't read anyone's messages."], "Turn on invitations", `${config.publicUrl}/?admin=${code}`, "This link works once and expires in 3 days. Don't forward it: whoever opens it can send invitations.");
    await col("invites").updateOne({ _id: doc.id }, { $set: { emailedAt: new Date() } });
  } catch (e) { await col("invites").deleteOne({ _id: doc.id }); throw e; }
}
const open = () => ({ usedBy: null, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });
const find = code => col("invites").findOne({ _id: hash(code), ...open() });
// Atomic: two people can never use the same invitation.
const claim = (code, userId, kind) => col("invites").findOneAndUpdate({ _id: hash(code), ...(kind ? { kind } : {}), ...open() }, { $set: { usedBy: userId, usedAt: new Date() } }, { returnDocument: "after" });
const release = code => col("invites").updateOne({ _id: hash(code) }, { $set: { usedBy: null, usedAt: null } });

// First start with email set up: send the owner their admin link, once.
async function sendFirstAdminLink(hasAdmin) {
  if (!config.adminEmail || !mailReady() || hasAdmin) return false;
  if (await col("meta").findOne({ _id: "admin_link_sent", to: config.adminEmail })) return false;
  await emailAdmin(config.adminEmail);
  await col("meta").replaceOne({ _id: "admin_link_sent" }, { to: config.adminEmail, at: new Date() }, { upsert: true });
  console.log("[admin] sent the admin link to ADMIN_EMAIL");
  return true;
}
module.exports = { hash, create, emailInvite, emailAdmin, find, claim, release, validEmail, mailReady, sendFirstAdminLink, sent };
