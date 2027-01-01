// Sends a fresh admin link to ADMIN_EMAIL:  npm run admin-link
const config = require("../src/config"); const db = require("../src/db"); const invites = require("../src/invites");
(async () => {
  if (!config.adminEmail) throw new Error("Set ADMIN_EMAIL first.");
  await db.connect(); await invites.emailAdmin(config.adminEmail); console.log("Admin link sent to ADMIN_EMAIL.");
})().catch(e => { console.error("Could not send it:", e.message); process.exitCode = 1; }).finally(() => db.close());
