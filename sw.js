// Keeps the app on the phone so it opens without a connection.
// CACHE_VERSION is a hash of the app files: run `node tools/stamp-sw.mjs` after any change (a test checks it).
// The address justajazz.github.io is shared with other apps, so only caches named receips-* are touched.
const CACHE_VERSION = "receips-d067abc822";

const APP_FILES = [
  "./", "index.html", "manifest.webmanifest", "css/app.css", "fonts/manrope-0.woff2", "fonts/manrope-1.woff2", "fonts/manrope-2.woff2",
  "icons/apple-touch-icon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
  "js/app.js", "js/claude.js", "js/demo.js", "js/icons.js", "js/media.js", "js/pipeline.js", "js/prompt.js",
  "js/receipt.js", "js/render.js", "js/settings.js", "js/sheet.js", "js/spend.js", "js/stats.js", "js/storage.js", "js/subs.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_VERSION).then((c) => c.addAll(APP_FILES.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("receips-") && k !== CACHE_VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE_VERSION).then((c) => c.match(event.request, { ignoreSearch: true })).then((hit) => hit ?? fetch(event.request)));
});
