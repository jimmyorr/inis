/**
 * Finnish Offline Service Worker (`sw.js`).
 *
 * Strategy (tuned for active development + offline reliability):
 * - Atomic versioned precache of the complete app shell & ES module graph so offline works immediately.
 * - Cross-origin requests (Google Analytics, Cloudflare Worker API/WebSockets) bypass SW completely.
 * - Navigations and local static assets use network-first (`cache: 'no-cache'` revalidation) so new
 *   deploys appear immediately without needing to bump `CACHE_NAME`, falling back to cache offline or after 3 seconds.
 * - Activates immediately on install (`skipWaiting`) because all modules are loaded upfront and fetched
 *   network-first; active tabs are never force-reloaded mid-game.
 *
 * Note: Only bump `CACHE_NAME` / edit `PRECACHE_URLS` when adding or removing precached files.
 */

const CACHE_PREFIX = 'finnish-pwa-';
const LEGACY_CACHE_PREFIX = 'inis-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}v5`;

/** How long to wait for the network before using the saved copy. */
const NETWORK_TIMEOUT_MS = 3000;
/** After a fallback, how long the rest of the page load keeps using saved copies. */
const PREFER_CACHE_MS = 15000;
let preferCacheUntil = 0;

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
  './src/engine/winter.js',
  './src/engine/cardResolver.js',
  './src/engine/feud.js',
  './src/engine/gameState.js',
  './src/engine/index.js',
  './src/engine/interrupts.js',
  './src/engine/prng.js',
  './src/engine/summer.js',
  './src/engine/victory.js',
  './src/engine/view.js',
  './src/mp/client.js',
  './src/mp/protocol.js',
  './src/ui/boardSvg.js',
  './src/ui/hand.js',
  './src/ui/help.js',
  './src/ui/hud.js',
  './src/ui/icons.js',
  './src/ui/main.js',
  './src/ui/modals.js',
  './src/ui/prompts.js',
  './src/ui/pwa.js',
  './src/ui/tooltip.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        // Fetch fresh copies so an upgrade never traps stale HTTP-cached modules
        const requests = PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' }));
        await cache.addAll(requests);
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith(CACHE_PREFIX) || key.startsWith(LEGACY_CACHE_PREFIX)) &&
              key !== CACHE_NAME
          )
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  const isNavigation = req.mode === 'navigate';
  event.respondWith(networkFirst(event, isNavigation));
});

/**
 * Network-first with a time limit. On a very weak signal the saved copy is served instead of
 * waiting, and the rest of that page load then comes from the cache too, so one load doesn't mix
 * files from two versions.
 */
async function networkFirst(event, isNavigation) {
  const req = event.request;
  const url = new URL(req.url);
  const matchOpts = { cacheName: CACHE_NAME };
  if (isNavigation) preferCacheUntil = 0;
  else if (Date.now() < preferCacheUntil) {
    const cached = await caches.match(req, matchOpts);
    if (cached) return cached;
  }

  let timedOut = false;
  const network = (async () => {
    const resp = isNavigation
      ? await fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' })
      : await fetch(req, { cache: 'no-cache' });
    if (!timedOut && resp.ok && resp.type === 'basic') {
      const cache = await caches.open(CACHE_NAME);
      // Navigations share one shell entry, ignoring ?room=XXXX
      cache.put(isNavigation ? './index.html' : req, resp.clone()).catch(() => {});
    }
    return resp;
  })();
  network.catch(() => {});

  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS);
  });
  try {
    const resp = await Promise.race([network, limit]);
    if (resp && resp.ok) return resp;
  } catch {
    // Offline: fall through to the cache
  } finally {
    clearTimeout(timer);
  }

  const cached = isNavigation
    ? (await caches.match('./index.html', matchOpts)) || (await caches.match('./', matchOpts))
    : await caches.match(req, matchOpts);
  if (cached) {
    timedOut = true;
    preferCacheUntil = Date.now() + PREFER_CACHE_MS;
    return cached;
  }
  // Nothing saved: keep waiting for the network (rejects if we're offline)
  return network;
}
