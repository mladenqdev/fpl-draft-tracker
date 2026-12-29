/**
 * Service Worker for FPL Draft Tracker PWA
 */

const CACHE_NAME = 'fpl-draft-v14';
const STATIC_ASSETS = [
  '/',
  '/static/styles.css',
  '/static/app.js',
  '/static/favicon.png',
  '/static/icons/icon.svg',
  '/static/icons/icon-favicon.svg',
  '/static/manifest.json'
];

// Install - cache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('Caching static assets');
      return cache.addAll(STATIC_ASSETS);
    })
  );
  self.skipWaiting();
});

// Activate - clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    })
  );
  self.clients.claim();
});

// Fetch - network first for API, cache first for static
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Player photos come straight from the Premier League's image server;
  // the browser's own cache handles them
  if (url.hostname === 'resources.premierleague.com') return;

  // API requests - network only (we want fresh data)
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request).catch(() => {
        // Return cached response if network fails
        return caches.match(event.request);
      })
    );
    return;
  }

  // Static assets - cache first, then network
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        // Return cached version, but also update cache in background
        fetch(event.request)
          .then((response) => {
            if (response.ok) {
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(event.request, response);
              });
            }
          })
          .catch(() => {});
        return cachedResponse;
      }

      // Not in cache - fetch from network
      return fetch(event.request).then((response) => {
        // Cache successful responses
        if (response.ok) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      });
    })
  );
});

// Push - live-event notifications for the selected team (Supabase edge fn).
// Payload: { title, body, tag, data:{ url } }
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data?.json() ?? {};
  } catch {
    // non-JSON / empty payload - fall through to a generic notification
  }

  event.waitUntil(
    self.registration.showNotification(data.title || 'FPL Draft Tracker', {
      body: data.body || '',
      tag: data.tag || undefined,
      renotify: !!data.tag,
      // icon = velika slika u notifikaciji (kolor); badge = status-bar
      // silueta - Android trazi monohrom sa alpha kanalom, inace beli kvadrat
      icon: '/static/icons/icon-192.png',
      badge: '/static/icons/badge.png',
      data: data.data || {}
    })
  );
});

// Tap - focus an existing window and tell the page to switch to Live
// (postMessage, jer fragment-navigacija ne bi okinula popstate koji app
// slusa), ili otvori nov prozor na #live.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/#live';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if ('focus' in client) {
            client.postMessage({ type: 'open-live' });
            return client.focus();
          }
        }
        return self.clients.openWindow(url);
      })
  );
});

