/**
 * INIS Offline Service Worker (`sw.js`).
 *
 * Strategy (tuned for active development + offline reliability):
 * - Atomic versioned precache of the complete app shell & ES module graph so offline works immediately.
 * - Cross-origin requests (Google Analytics, Cloudflare Worker API/WebSockets) bypass SW completely.
 * - Navigations and local static assets use network-first (`cache: 'no-cache'` revalidation) so new
 *   deploys appear immediately without needing to bump `CACHE_NAME`, falling back to cache offline.
 * - On updates, waits quietly until the UI sends `{ type: 'SKIP_WAITING' }` so active games are never disrupted.
 *
 * Note: Only bump `CACHE_NAME` / edit `PRECACHE_URLS` when adding or removing precached files.
 */

const CACHE_PREFIX = 'inis-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}v2`;

const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './src/ai/bot.js',
  './src/ai/runBot.js',
  './src/controller/localSession.js',
  './src/controller/onlineSession.js',
  './src/data/cards.js',
  './src/data/territories.js',
  './src/engine/assembly.js',
  './src/engine/cardResolver.js',
  './src/engine/clash.js',
  './src/engine/gameState.js',
  './src/engine/index.js',
  './src/engine/interrupts.js',
  './src/engine/prng.js',
  './src/engine/season.js',
  './src/engine/victory.js',
  './src/engine/view.js',
  './src/mp/client.js',
  './src/mp/protocol.js',
  './src/ui/boardSvg.js',
  './src/ui/hand.js',
  './src/ui/help.js',
  './src/ui/hud.js',
  './src/ui/main.js',
  './src/ui/modals.js',
  './src/ui/prompts.js',
  './src/ui/pwa.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Fetch fresh copies so an upgrade never traps stale HTTP-cached modules
      const requests = PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' }));
      await cache.addAll(requests);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  // HTML navigations: network-first (revalidated), falling back to cached shell (ignoring ?room=XXXX)
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const networkResp = await fetch(url.href, {
            cache: 'no-cache',
            credentials: 'same-origin',
          });
          if (networkResp && networkResp.ok && networkResp.type === 'basic') {
            const cache = await caches.open(CACHE_NAME);
            cache.put('./index.html', networkResp.clone()).catch(() => {});
          }
          return networkResp;
        } catch {
          const cached = await caches.match('./index.html', { ignoreSearch: true });
          if (cached) return cached;
          const rootCached = await caches.match('./', { ignoreSearch: true });
          if (rootCached) return rootCached;
          throw new Error('Offline and no cached app shell available.');
        }
      })()
    );
    return;
  }

  // Same-origin static assets: network-first (revalidated) so deploys show up immediately, cache fallback offline
  event.respondWith(
    (async () => {
      try {
        const networkResp = await fetch(req, { cache: 'no-cache' });
        if (networkResp && networkResp.ok && networkResp.type === 'basic') {
          const cache = await caches.open(CACHE_NAME);
          cache.put(req, networkResp.clone()).catch(() => {});
        }
        return networkResp;
      } catch {
        const cached = await caches.match(req, { ignoreSearch: false });
        if (cached) return cached;
        throw new Error(`Offline and not cached: ${url.pathname}`);
      }
    })()
  );
});
