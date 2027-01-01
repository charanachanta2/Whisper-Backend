// Hush service worker: opens the app instantly (even offline) and shows notifications.
const SHELL = "hush-shell-1", FILES = "hush-files-1";
self.addEventListener("install", e => e.waitUntil((async () => {
  const r = await fetch("/", { cache: "no-cache" }); // keep a copy from the very first visit
  if (r.ok) { const html = await r.clone().text(); await (await caches.open(SHELL)).put("/", r); await (await caches.open(FILES)).addAll([...html.matchAll(/"(\/assets\/[^"]+)"/g)].map(m => m[1])); }
  await self.skipWaiting();
})()));
self.addEventListener("activate", e => e.waitUntil((async () => { for (const k of await caches.keys()) if (![SHELL, FILES].includes(k)) await caches.delete(k); await self.clients.claim(); })()));
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname.startsWith("/assets/")) e.respondWith((async () => { const c = await caches.open(FILES), hit = await c.match(e.request); if (hit) return hit; const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; })());
  else if (e.request.mode === "navigate") e.respondWith((async () => {
    const c = await caches.open(SHELL);
    try { const r = await fetch(e.request); if (r.ok) { const html = await r.clone().text(); const old = await c.match("/"); if (!old || (await old.text()) !== html) { await c.put("/", r.clone()); const f = await caches.open(FILES); for (const k of await f.keys()) if (!html.includes(new URL(k.url).pathname) && /index-/.test(k.url)) f.delete(k); } } return r; }
    catch (_) { return (await c.match("/")) || Response.error(); }
  })());
});
self.addEventListener("push", e => {
  let d = {}; try { d = e.data.json(); } catch (_) {}
  const call = d.kind === "call";
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || "Hush", { body: d.body || "", tag: d.tag, renotify: Boolean(d.tag), icon: "/icon-192.png", badge: "/badge.png", data: d, vibrate: call ? [400, 200, 400, 200, 400, 200, 400] : [60, 40, 90], requireInteraction: call });
    if (d.badge && navigator.setAppBadge) navigator.setAppBadge(d.badge).catch(() => {});
  })());
});
self.addEventListener("notificationclick", e => {
  e.notification.close(); const d = e.notification.data || {};
  e.waitUntil((async () => {
    const w = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))[0];
    if (w) { await w.focus(); return w.postMessage({ type: "open", data: d }); }
    await self.clients.openWindow(d.roomId ? `/?room=${encodeURIComponent(d.roomId)}` : d.kind ? "/?activity=1" : "/");
  })());
});
