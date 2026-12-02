const V = "lb-shell-v3", IMG = "lb-img-v1", OFFLINE = "lb-offline-v1";
const SHELL = ["./", "index.html", "style.css", "native.css", "home.css", "icon.svg", "js/catalog.js", "js/player.js", "js/lyrics.js", "js/storage.js", "js/native.js", "js/app.js", "vendor/vue.global.prod.js", "vendor/fuse.min.js"];
self.addEventListener("install", (e) => e.waitUntil(
  caches.open(V).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((k) => Promise.all(k.filter((x) => x !== V && x !== IMG && x !== OFFLINE).map((x) => caches.delete(x)))).then(() => clients.claim())));
self.addEventListener("fetch", (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname === "/api/stream" || u.pathname === "/api/thumb" || u.pathname.startsWith("/musiques/")) {
    if (r.headers.has("range")) return;
    e.respondWith(caches.open(OFFLINE).then((c) => c.match(r)).then((hit) => hit || fetch(r)));
    return;
  }
  if (u.pathname.startsWith("/api/")) return;
  if (u.pathname.endsWith("catalogue.json")) {
    e.respondWith(fetch(r).then((x) => { const c = x.clone(); caches.open(V).then((h) => h.put(r, c)); return x; }).catch(() => caches.match(r)));
    return;
  }
  const store = u.pathname.includes("/covers/") ? IMG : V;
  e.respondWith(caches.match(r).then((hit) => hit || fetch(r).then((x) => { if (x.ok) { const c = x.clone(); caches.open(store).then((h) => h.put(r, c)); } return x; })));
});
