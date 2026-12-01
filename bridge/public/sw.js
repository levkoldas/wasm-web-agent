const scope = self.registration.scope;
const cachePrefix = "workbench:" + scope + ":";
const cacheName = cachePrefix + "WORKBENCH_CACHE_VERSION";
const entries = new Set(WORKBENCH_CACHE_FILES.map((file) => new URL(file, scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll([...entries])));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(cachePrefix) && name !== cacheName).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(scope)) return;

  if (request.mode === "navigate") {
    const path = new URL(request.url);
    path.search = "";
    const page = path.href === scope ? new URL("index.html", scope).href : path.href;
    if (!entries.has(page) || !page.endsWith(".html")) return;
    event.respondWith(fetch(request).catch(async () => (await caches.match(page, { cacheName })) ?? Response.error()));
  } else if (entries.has(request.url)) {
    event.respondWith(caches.match(request, { cacheName, ignoreVary: true }).then((cached) => cached ?? fetch(request)));
  }
});
