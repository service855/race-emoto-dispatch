// Keeps the dispatch board open when a phone drops between Wi-Fi zones.
// The shell stays on the phone, and a reload with no signal shows the board
// (it reconnects by itself) instead of the browser's offline screen.
const SHELL = 'race-emoto-shell-v1';

function isShell(pathname) {
  return pathname === '/'
    || pathname === '/index.html'
    || pathname === '/pack'
    || pathname === '/dispatch'
    || pathname === '/dispatch/print'
    || pathname === '/dispatch/manifests'
    || pathname === '/dispatch/settings'
    || pathname.startsWith('/orders/')
    || pathname.startsWith('/dispatch/orders/');
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate' && isShell(url.pathname)) {
    event.respondWith(networkThenCache(req, url.pathname));
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname === '/logo.webp' || url.pathname === '/favicon.png') {
    event.respondWith(cacheFirst(req));
  }
});

async function networkThenCache(req, pathname) {
  const cache = await caches.open(SHELL);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), 8000)),
    ]);
    const type = res.headers.get('content-type') || '';
    if (res.ok && type.includes('text/html') && !res.redirected) cache.put(pathname, res.clone());
    return res;
  } catch {
    const hit = await cache.match(pathname) || await cache.match('/');
    if (hit) return hit;
    return new Response(
      '<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="#0B0B0C"><title>No signal · Race E-Moto Dispatch</title></head><body style="margin:0;background:#F3F5F6;color:#0B0B0C;font:500 18px/1.45 Montserrat,system-ui,sans-serif"><header style="background:#0B0B0C;color:#fff;padding:16px 24px;font-family:Oswald,Impact,sans-serif;letter-spacing:.04em;text-transform:uppercase">Race E-Moto Dispatch</header><main style="padding:32px"><h2 style="font-family:Oswald,Impact,sans-serif;letter-spacing:.03em;text-transform:uppercase;margin:0 0 12px">No signal</h2><p style="color:rgba(11,11,12,.62)">Move back into Wi-Fi range. This page reloads by itself.</p></main><script>setTimeout(function(){location.reload()},5000)</script></body></html>',
      { headers: { 'content-type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow' } },
    );
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}
