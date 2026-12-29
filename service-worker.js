/**
 * Service Worker — آبان کلکتور PWA
 * Caches ONLY static shell assets & TinyASR WASM/model files.
 * NEVER caches Google Sheets Apps Script API, Groq API, or Gemini API responses.
 */
const STATIC_CACHE = 'aban-static-v17.4';
const TINYASR_CACHE = 'aban-tinyasr-v1';

const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './assets/logo.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './js/data.js',
  './js/api.js',
  './js/invoice-middleware.js',
  './js/brain.js',
  './js/pdf-tools.js',
  './js/tinyasr-engine.js',
  './js/app.js',
  './js/ai-assistant.js'
];

function isApiNeverCache(urlObj) {
  const host = urlObj.hostname.toLowerCase();
  return (
    host.includes('script.google.com') ||
    host.includes('googleusercontent.com') ||
    host.includes('googleapis.com') && !host.includes('fonts.googleapis.com') ||
    host.includes('api.groq.com')
  );
}

function isTinyAsrAsset(urlObj) {
  return urlObj.hostname === 'dkaraush.github.io' && urlObj.pathname.startsWith('/tinyasr/');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== STATIC_CACHE && k !== TINYASR_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1. NEVER cache live Google Sheets / Groq / Gemini API calls
  if (isApiNeverCache(url)) {
    return;
  }

  // 2. Cache-first for TinyASR WASM & 34MB Persian model
  if (isTinyAsrAsset(url)) {
    event.respondWith(
      caches.open(TINYASR_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          cache.put(req, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  // 3. Network-first (with offline cache fallback) for same-origin app shell so updates apply immediately
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        try {
          const netRes = await fetch(req);
          if (netRes && netRes.ok) {
            cache.put(req, netRes.clone());
          }
          return netRes;
        } catch (err) {
          const cached = await cache.match(req, { ignoreSearch: true });
          return cached || Response.error();
        }
      })
    );
    return;
  }

  // 4. Stale-while-revalidate for Vazirmatn fonts
  if (url.hostname.includes('fonts.g')) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const fetchPromise = fetch(req)
          .then((netRes) => {
            if (netRes && netRes.ok) {
              cache.put(req, netRes.clone());
            }
            return netRes;
          })
          .catch(() => cached);
        return cached || fetchPromise;
      })
    );
  }
});
