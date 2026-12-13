/*
 * WatchLog service worker — Cache-First, offline-first, no CDNs.
 * All paths are relative so the app works from any subdirectory.
 */
const CACHE_NAME = "watchlog-v1.5.13";

const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./js/app.js",
  "./js/catalog.js",
  "./js/i18n.js",
  "./js/storage.js",
  "./js/scraper.js",
  "./js/demo.js",
  "./favicon.svg",
  "./favicon.svg?v=1.5.13",
  "./favicon.ico",
  "./favicon.ico?v=1.5.13",
  "./icons/icon-192.png",
  "./icons/icon-192.png?v=1.5.13",
  "./icons/icon-512.png",
  "./icons/icon-512.png?v=1.5.13",
  "./icons/apple-touch-icon.png",
  "./assets/badge-license.svg",
  "./assets/badge-pages.svg",
  "./assets/posters/naruto-shippuden.svg",
  "./assets/posters/severance.svg",
  "./assets/posters/dune-part-two.svg",
  "./assets/posters/the-bear.svg",
  "./assets/posters/arcane.svg",
  "./assets/posters/parasite.svg",
  "./assets/posters/frieren.svg",
  "./assets/posters/dark.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      caches
        .match(request)
        .then((cached) => cached || fetch(request))
        .then((response) => {
          const cacheable = response && response.ok ? response.clone() : null;
          if (cacheable) caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", cacheable));
          return response;
        })
        .catch(() => caches.match("./index.html").then((cached) => cached || caches.match("./"))),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (!response || !response.ok) return response;
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        return response;
      });
    }),
  );
});
