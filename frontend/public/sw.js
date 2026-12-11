/**
 * LIMRA Restaurant PWA Service Worker (v2.5)
 * Provides full offline shell + Vite bundle precaching, network-first navigation with query fallback,
 * stale-while-revalidate for static assets with MIME compatibility guards, and warm runtime asset caching.
 * Strictly bypasses API requests, Razorpay, Supabase, Vite dev/HMR modules, and dynamic database endpoints.
 */

const CACHE_NAME = 'limra-pwa-v2.5';

function isViteDevRequest(url) {
  const pathname = url?.pathname || '';
  const search = url?.search || '';
  if (
    pathname.startsWith('/@vite/') ||
    pathname.startsWith('/@fs/') ||
    pathname.startsWith('/@id/') ||
    pathname.startsWith('/__vite') ||
    pathname.startsWith('/node_modules/')
  ) {
    return true;
  }
  if (/[?&](import|direct|t=|html-proxy|worker|url|raw)(=|&|$)/.test(search)) {
    return true;
  }
  if (self.location?.port === '5173' && pathname.startsWith('/src/')) {
    return true;
  }
  return false;
}

function isResponseCompatibleWithRequest(req, res) {
  if (!res || res.status !== 200) return false;
  const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
  if (req?.destination === 'style') {
    if (
      contentType &&
      (contentType.includes('javascript') ||
        contentType.includes('ecmascript') ||
        contentType.includes('text/html'))
    ) {
      return false;
    }
  }
  if (req?.destination === 'script') {
    if (contentType && (contentType.includes('text/css') || contentType.includes('text/html'))) {
      return false;
    }
  }
  return true;
}

const STATIC_PRECACHE = [
  '/',
  '/index.html',
  '/admin.html',
  '/admin-login.html',
  '/portal.html',
  '/privacy.html',
  '/table/index.html',
  '/table/qr-admin.html',
  '/manifest.json',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/images/logo.png',
  '/images/food_starters.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    console.log('[SW] Precaching app shell & Vite bundles');

    await Promise.allSettled(
      STATIC_PRECACHE.map((url) =>
        cache.add(url).catch((err) => {
          console.warn('[SW] Precache shell skip:', url, err?.message || err);
        })
      )
    );

    try {
      const manifestRes = await fetch('/sw-assets.json', { cache: 'no-cache' });
      if (manifestRes && manifestRes.ok) {
        const manifest = await manifestRes.json();
        const manifestAssets = Array.isArray(manifest?.assets) ? manifest.assets : [];
        await Promise.allSettled(
          manifestAssets.map((assetUrl) =>
            cache.add(assetUrl).catch((err) => {
              console.warn('[SW] Precache bundle skip:', assetUrl, err?.message || err);
            })
          )
        );
      }
    } catch (err) {
      console.warn('[SW] sw-assets.json not available yet (dev mode):', err?.message || err);
    }
  })());
  self.skipWaiting();
});

self.addEventListener('message', (event) => {
  const data = event?.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'CACHE_URLS' && Array.isArray(data.urls)) {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const validUrls = data.urls
        .filter((u) => typeof u === 'string' && u.length > 0)
        .filter((u) => {
          try {
            const parsed = new URL(u, self.location.origin);
            return (
              parsed.origin === self.location.origin &&
              !parsed.pathname.startsWith('/api/') &&
              !isViteDevRequest(parsed)
            );
          } catch {
            return false;
          }
        });

      await Promise.allSettled(
        validUrls.map(async (u) => {
          const existing = await cache.match(u);
          if (!existing) {
            await cache.add(u);
          }
        })
      );
    })());
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key.startsWith('limra-pwa-')) {
            console.log('[SW] Removing outdated cache:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // 1. Never cache non-GET requests
  if (req.method !== 'GET') {
    return;
  }

  // 2. Never cache or intercept API, Supabase, Razorpay, external dynamic endpoints, or Vite dev/HMR requests
  if (
    url.pathname.startsWith('/api/') ||
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('razorpay.com') ||
    url.hostname.includes('google.com') ||
    url.hostname.includes('googleapis.com') ||
    url.pathname.includes('/auth/') ||
    isViteDevRequest(url)
  ) {
    return;
  }

  // 3. Navigation requests (HTML pages): Network-First, fallback to Cache (including query-agnostic match)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const cached =
            (await caches.match(req)) ||
            (await caches.match(url.pathname)) ||
            (await caches.match(req, { ignoreSearch: true }));
          if (cached) return cached;

          if (url.pathname.includes('/admin-login')) {
            return (await caches.match('/admin-login.html')) || (await caches.match('/'));
          }
          if (
            url.pathname.includes('/cashier') ||
            url.pathname.includes('/waiter') ||
            url.pathname.includes('/delivery') ||
            url.pathname.includes('/kitchen') ||
            url.pathname.includes('/stock-user') ||
            url.pathname.includes('/portal')
          ) {
            return (await caches.match('/portal.html')) || (await caches.match('/admin.html')) || (await caches.match('/'));
          }
          if (url.pathname.includes('/admin')) {
            return (await caches.match('/admin.html')) || (await caches.match('/'));
          }
          if (url.pathname.includes('/table/qr-admin')) {
            return (await caches.match('/table/qr-admin.html')) || (await caches.match('/table/index.html'));
          }
          if (url.pathname.includes('/table')) {
            return (await caches.match('/table/index.html')) || (await caches.match('/'));
          }
          if (url.pathname.includes('/privacy')) {
            return (await caches.match('/privacy.html')) || (await caches.match('/index.html'));
          }
          return (await caches.match('/index.html')) || (await caches.match('/'));
        })
    );
    return;
  }

  // 4. Static assets (JS, MJS, CSS, JSON, images, fonts, /assets/, /src/, /images/): Stale-While-Revalidate
  const isStatic =
    url.pathname.match(/\.(js|mjs|css|json|png|jpg|jpeg|svg|webp|gif|woff2?|ttf|ico)$/i) ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/images/');

  if (isStatic) {
    event.respondWith(
      (async () => {
        const exactCached = await caches.match(req);
        const fallbackCached = exactCached || (await caches.match(req, { ignoreSearch: true }));
        const cached = isResponseCompatibleWithRequest(req, fallbackCached) ? fallbackCached : null;

        const fetchPromise = fetch(req)
          .then((networkRes) => {
            if (isResponseCompatibleWithRequest(req, networkRes)) {
              const copy = networkRes.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
            }
            return networkRes;
          })
          .catch(() => cached);

        return cached || fetchPromise;
      })()
    );
  }
});
