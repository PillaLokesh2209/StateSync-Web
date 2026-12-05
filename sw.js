const CACHE_VERSION = 'v3';
const PRECACHE_NAME = `statesync-precache-${CACHE_VERSION}`;
const RUNTIME_CACHE_NAME = `statesync-runtime-${CACHE_VERSION}`;
const FONTS_CACHE_NAME = `statesync-fonts-${CACHE_VERSION}`;

const BYPASS_HOSTS = [
  'firestore.googleapis.com',
  'firebase.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'www.googleapis.com',
];

function toAbsoluteUrl(url) {
  return new URL(url, self.location.origin).href;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE_NAME);
      const urlsToCache = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'].map(
        toAbsoluteUrl
      );

      await Promise.all(
        urlsToCache.map(async (url) => {
          try {
            const response = await fetch(url, { cache: 'reload' });
            if (response.ok) {
              await cache.put(url, response);
            }
          } catch {
            // Best-effort precaching
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  const activeCaches = new Set([PRECACHE_NAME, RUNTIME_CACHE_NAME, FONTS_CACHE_NAME]);

  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith('statesync-') && !activeCaches.has(name))
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

async function fetchWithTimeout(request, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function handleNavigationRequest(request) {
  try {
    const networkResponse = await fetchWithTimeout(request, 4000);
    if (networkResponse && networkResponse.ok) {
      const cache = await caches.open(PRECACHE_NAME);
      await cache.put(toAbsoluteUrl('/'), networkResponse.clone());
      await cache.put(toAbsoluteUrl('/index.html'), networkResponse.clone());
      return networkResponse;
    }
  } catch {
    // Offline or timeout: fall through to cached HTML shell
  }

  const cachedExact = await caches.match(request, {
    ignoreSearch: true,
    ignoreVary: true,
  });
  if (cachedExact) return cachedExact;

  const cachedRoot = await caches.match(toAbsoluteUrl('/'), { ignoreVary: true });
  if (cachedRoot) return cachedRoot;

  const cachedIndex = await caches.match(toAbsoluteUrl('/index.html'), {
    ignoreVary: true,
  });
  if (cachedIndex) return cachedIndex;

  return new Response(
    '<!doctype html><html><body style="font-family:sans-serif;padding:2rem;"><h1>StateSync Web</h1><p>Offline cache is not initialized yet. Connect briefly and reload once to enable offline mode.</p></body></html>',
    {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }
  );
}

async function handleNetworkFirstAsset(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const networkResponse = await fetchWithTimeout(request, 4000);
    if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
      await cache.put(request, networkResponse.clone());
      return networkResponse;
    }
  } catch {
    // Fall back to cache when offline
  }

  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;

  const cachedWithoutSearch = await caches.match(request, {
    ignoreSearch: true,
    ignoreVary: true,
  });
  if (cachedWithoutSearch) return cachedWithoutSearch;

  return Response.error();
}

async function handleCacheFirstAsset(request, cacheName) {
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return cached;

  try {
    const networkResponse = await fetch(request);
    if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
      const cache = await caches.open(cacheName);
      await cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch {
    return Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') {
    return;
  }

  const url = new URL(request.url);

  if (BYPASS_HOSTS.some((host) => url.hostname.includes(host))) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  if (
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(handleCacheFirstAsset(request, FONTS_CACHE_NAME));
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname.startsWith('/__vite_ping') || url.pathname === '/sw.js') {
    return;
  }

  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.ico') ||
    url.pathname.endsWith('.woff2')
  ) {
    event.respondWith(handleCacheFirstAsset(request, PRECACHE_NAME));
    return;
  }

  event.respondWith(handleNetworkFirstAsset(request, RUNTIME_CACHE_NAME));
});
