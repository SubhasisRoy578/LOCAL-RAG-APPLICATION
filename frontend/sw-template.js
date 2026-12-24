/* LocalRAG service worker. Built by the Vite plugin in vite.config.ts. */
const VERSION = '__BUILD_VERSION__';
const PRECACHE_URLS = __PRECACHE_MANIFEST__;
// Heavy optional files (workers, PDF reader, ONNX runtime) are cached on first use.
const RUNTIME_URLS = __RUNTIME_MANIFEST__;
const CACHE_PREFIX = 'localrag-precache-';
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;
const APP_SHELL = '/index.html';
const PRECACHE_SET = new Set(PRECACHE_URLS);
const RUNTIME_SET = new Set(RUNTIME_URLS);

// Cache the app files during install. A new version waits until the user
// confirms the update, so open pages keep their current files.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const request = new Request(url, { cache: 'reload' });
            await cache.add(request);
          } catch (error) {
            // One missing optional file must not stop the install.
            console.warn('[LocalRAG] Could not cache', url, error);
          }
        }),
      );
    })(),
  );
});

// Remove old app caches on activation. Model files (transformers-cache),
// IndexedDB and localStorage are never touched.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (data.type === 'GET_VERSION' && event.source) {
    event.source.postMessage({ type: 'VERSION', version: VERSION });
  }
});

async function cachedAppShell() {
  const cache = await caches.open(CACHE_NAME);
  const options = { ignoreVary: true };
  return (await cache.match(APP_SHELL, options)) || (await cache.match('/', options));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only app files from this site are cached here. Model downloads and other
  // external requests go directly to the network.
  if (url.origin !== self.location.origin) return;
  // The service worker file must always come from the network so updates work.
  if (url.pathname === '/sw.js') return;
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    // All routes use the cached single-page app shell when offline.
    event.respondWith(
      (async () => {
        const shell = await cachedAppShell();
        if (shell) return shell;
        try {
          return await fetch(request);
        } catch {
          return new Response(
            '<!doctype html><meta charset="utf-8"><title>LocalRAG</title><p>LocalRAG is offline and its app files are not cached yet. Connect to the internet and reload once.</p>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          );
        }
      })(),
    );
    return;
  }

  // Only app files from this build are served from the cache. Other same-origin
  // paths go straight to the network and are never cached by this worker.
  const isRuntime = RUNTIME_SET.has(url.pathname);
  if (!PRECACHE_SET.has(url.pathname) && !isRuntime) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: true, ignoreVary: true });
      if (cached) return cached;
      try {
        const response = await fetch(request);
        // Save heavy optional files after their first successful download.
        if (isRuntime && response.ok) {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })(),
  );
});
