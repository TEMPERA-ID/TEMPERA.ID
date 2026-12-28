/* TEMPERA PWA — cache shell beranda saja.
 * Jangan cache API, transaksi, halaman mitra, invoice, pembayaran, atau data pribadi.
 */
const CACHE_NAME = 'tempera-home-v1';
const HOME_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/css/main.css?v=20261120v2',
  '/css/driver.css',
  '/css/tailwind.css?v=20261106b',
  '/js/main.js?v=20261120v3'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(HOME_URLS.map(async (url) => {
      try {
        const response = await fetch(url, { cache: 'reload' });
        if (response.ok && response.type === 'basic') {
          await cache.put(url, response);
        }
      } catch (error) {
        // Satu aset gagal tidak boleh menggagalkan instalasi service worker.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('tempera-home-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  // Jangan menyimpan halaman privat, dokumen, pembayaran, atau endpoint data.
  if (/\/(mitra|panel|invoice|surat-jalan|kas-bayar|verifikasi|ulasan)(\.html)?(?:\/|$)/i.test(url.pathname)) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/functions/')) return;

  if (request.mode === 'navigate') {
    // Beranda: utamakan versi terbaru dari jaringan, gunakan shell tersimpan saat offline.
    if (url.pathname === '/' || url.pathname === '/index.html') {
      event.respondWith((async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put('/index.html', response.clone());
          }
          return response;
        } catch (error) {
          return (await caches.match('/index.html')) || Response.error();
        }
      })());
    }
    return;
  }

  // Cache hanya aset shell yang tercantum; request data/API tidak pernah masuk cache.
  const isShellAsset = HOME_URLS.some((path) => {
    const target = new URL(path, self.location.origin);
    return target.pathname === url.pathname && target.search === url.search;
  });
  if (!isShellAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    const network = fetch(request).then((response) => {
      if (response.ok && response.type === 'basic') cache.put(request, response.clone());
      return response;
    }).catch(() => null);
    return cached || await network || Response.error();
  })());
});
