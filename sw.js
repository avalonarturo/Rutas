// Guarda la app para que abra sin cobertura. El mapa sí necesita datos.
const C = 'rutas-1', LIB = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/';
const F = ['./', 'index.html', 'app.js', 'manifest.json', 'icon.png', LIB + 'leaflet.js', LIB + 'leaflet.css'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(F)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = e.request.url;
  if (e.request.method !== 'GET' || !(u.startsWith(self.registration.scope) || u.startsWith(LIB))) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; }).catch(() => caches.match(e.request, {ignoreSearch: true})));
});
