// Guarda la app para que abra sin cobertura. El mapa sí necesita datos.
const C = 'rutas-2', LIB = 'https://cdn.jsdelivr.net/npm/';
const F = ['./', 'index.html', 'app.js', 'manifest.json', 'icon.png', LIB + 'leaflet@1.9.4/dist/leaflet.js', LIB + 'leaflet@1.9.4/dist/leaflet.css', LIB + 'maplibre-gl@5.6.1/dist/maplibre-gl.js', LIB + 'maplibre-gl@5.6.1/dist/maplibre-gl.css', LIB + '@maplibre/maplibre-gl-leaflet@0.1.3/leaflet-maplibre-gl.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(F)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('rutas-') && x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = e.request.url;
  if (e.request.method !== 'GET' || !(u.startsWith(self.registration.scope) || u.startsWith(LIB))) return;
  e.respondWith(fetch(e.request, u.startsWith(LIB) ? {} : {cache: 'no-cache'}).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; }).catch(() => caches.match(e.request, {ignoreSearch: true})));
});
