'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const num = (n, d = 0) => n.toLocaleString('es-ES', {minimumFractionDigits: d, maximumFractionDigits: d});
const hms = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, p = x => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };
const dur = ms => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const avg = t => t.moving > 0 ? t.dist / (t.moving / 1000) * 3.6 : 0;
function meters(a, b) {
  const r = Math.PI / 180, x = Math.sin((b[0] - a[0]) * r / 2), y = Math.sin((b[1] - a[1]) * r / 2);
  return 12742000 * Math.asin(Math.sqrt(x * x + Math.cos(a[0] * r) * Math.cos(b[0] * r) * y * y));
}

/* ---------- Cálculo de la ruta ----------
   pts: [lat, lon, hora, salto]. salto 1 = corte de GPS (tramo estimado en recta), 2 = tras una pausa. */
const newTrip = now => ({id: now, start: now, end: now, name: '', dist: 0, moving: 0, paused: 0, gaps: 0, pts: [], lastT: 0, brk: 0, bad: 0});
function addFix(t, lat, lon, now, speed, acc) {
  if (acc > 60) return false;
  const p = [lat, lon, now, 0], a = t.pts[t.pts.length - 1];
  if (!a || t.brk) { p[3] = a ? 2 : 0; t.brk = 0; t.pts.push(p); t.lastT = t.end = now; return true; }
  const dt = now - t.lastT, d = meters(a, p), since = (now - a[2]) / 1000;
  if (dt <= 0) return false;
  if (d / Math.max(since, 1) > 83 && t.bad < 5) { t.bad++; return false; }      // salto imposible (>300 km/h)
  if (t.bad >= 5) { p[3] = 2; t.pts.push(p); t.bad = 0; t.lastT = t.end = now; return true; }
  t.bad = 0; t.lastT = t.end = now;
  if (dt > 20000) {                                                            // túnel, pantalla apagada u otra app
    if (d > 100) { t.dist += d; t.moving += dt; t.gaps += dt; p[3] = 1; t.pts.push(p); }
    return true;
  }
  const v = speed != null && speed >= 0 ? speed : d / Math.max(since, 1);
  if (v > 1) { t.moving += dt; if (d >= 5) { t.dist += d; t.pts.push(p); } }
  return true;
}

/* ---------- Guardado en el iPhone ---------- */
const dbp = new Promise((ok, no) => {
  const r = indexedDB.open('rutas', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('trips', {keyPath: 'id'}); r.result.createObjectStore('meta'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function store(name, mode, fn) {
  const tx = (await dbp).transaction(name, mode), q = fn(tx.objectStore(name));
  return new Promise((ok, no) => { tx.oncomplete = () => ok(q && q.result); tx.onerror = tx.onabort = () => no(tx.error); });
}
const saveActive = () => trip && store('meta', 'readwrite', s => s.put({trip, pausedAt}, 'active')).catch(() => say('No puedo guardar la ruta: revisa el espacio libre del iPhone.'));

/* ---------- Mapas ---------- */
const HAS = typeof L !== 'undefined', GL = HAS && typeof maplibregl !== 'undefined' && !!L.maplibreGL;
const OFM = 'https://tiles.openfreemap.org';
let dark = true; try { dark = localStorage.mapa !== 'd'; } catch {}
const width = (...z) => ['interpolate', ['exponential', 1.5], ['zoom'], ...z];
const road = (id, cls, color, w, min) => ({id, type: 'line', source: 'o', 'source-layer': 'transportation', minzoom: min, filter: ['in', ['get', 'class'], ['literal', cls]], layout: {'line-cap': 'round', 'line-join': 'round'}, paint: {'line-color': color, 'line-width': w}});
const label = (id, cls, size, color, min, font = 'Noto Sans Regular') => ({id, type: 'symbol', source: 'o', 'source-layer': 'place', minzoom: min, filter: ['in', ['get', 'class'], ['literal', cls]], layout: {'text-field': ['coalesce', ['get', 'name:es'], ['get', 'name']], 'text-font': [font], 'text-size': size, 'text-max-width': 8}, paint: {'text-color': color, 'text-halo-color': '#1b1d22', 'text-halo-width': 1.5}});
const NIGHT = {version: 8, glyphs: OFM + '/fonts/{fontstack}/{range}.pbf', sources: {o: {type: 'vector', url: OFM + '/planet'}}, layers: [
  {id: 'bg', type: 'background', paint: {'background-color': '#1b1d22'}},
  {id: 'wood', type: 'fill', source: 'o', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass']]], paint: {'fill-color': '#1d2a26', 'fill-opacity': .8}},
  {id: 'park', type: 'fill', source: 'o', 'source-layer': 'park', paint: {'fill-color': '#1f302a', 'fill-opacity': .5}},
  {id: 'town', type: 'fill', source: 'o', 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'commercial', 'industrial', 'retail']]], paint: {'fill-color': '#25272e'}},
  {id: 'water', type: 'fill', source: 'o', 'source-layer': 'water', paint: {'fill-color': '#152f45'}},
  {id: 'river', type: 'line', source: 'o', 'source-layer': 'waterway', paint: {'line-color': '#1d3f5b', 'line-width': 1}},
  {id: 'building', type: 'fill', source: 'o', 'source-layer': 'building', minzoom: 14, paint: {'fill-color': '#2c2f37'}},
  road('small', ['minor', 'service', 'track'], '#3d414b', width(11, .4, 14, 2.5, 18, 16), 11),
  road('mid', ['secondary', 'tertiary'], '#5a5f6c', width(8, .5, 13, 3, 18, 20), 8),
  road('big', ['primary', 'trunk'], '#8b8578', width(6, .7, 13, 4, 18, 24), 6),
  road('moto', ['motorway'], '#c79a6b', width(5, .8, 13, 5, 18, 26), 5),
  {id: 'border', type: 'line', source: 'o', 'source-layer': 'boundary', filter: ['<=', ['get', 'admin_level'], 4], paint: {'line-color': '#565a66', 'line-dasharray': [3, 3]}},
  {id: 'street', type: 'symbol', source: 'o', 'source-layer': 'transportation_name', minzoom: 13, layout: {'symbol-placement': 'line', 'text-field': ['coalesce', ['get', 'name'], ['get', 'ref'], ''], 'text-font': ['Noto Sans Regular'], 'text-size': 13}, paint: {'text-color': '#b9bcc6', 'text-halo-color': '#1b1d22', 'text-halo-width': 1.5}},
  {id: 'ref', type: 'symbol', source: 'o', 'source-layer': 'transportation_name', minzoom: 8, maxzoom: 13, filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]], layout: {'symbol-placement': 'line', 'symbol-spacing': 350, 'text-field': ['coalesce', ['get', 'ref'], ''], 'text-rotation-alignment': 'viewport', 'text-font': ['Noto Sans Bold'], 'text-size': 11}, paint: {'text-color': '#e6c39c', 'text-halo-color': '#1b1d22', 'text-halo-width': 2}},
  label('village', ['village', 'suburb', 'hamlet'], 13, '#aeb2bd', 10), label('town2', ['town'], 15, '#d3d5dc', 8), label('city', ['city'], 19, '#f7f5f1', 5, 'Noto Sans Bold')
]};
const maps = [];
function raster(m) {                                        // plan B si el mapa nítido no carga
  if (m.base) m.removeLayer(m.base); m.plain = true;
  m.base = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(m);
  m.getContainer().classList.toggle('raster', dark);
}
function paint(m) {
  if (!GL || m.plain) return raster(m);
  if (m.base) m.removeLayer(m.base);
  try {
    const b = m.base = L.maplibreGL({style: dark ? NIGHT : OFM + '/styles/liberty', attributionControl: {customAttribution: '<a href="https://openfreemap.org">OpenFreeMap</a> © OpenMapTiles, <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}}).addTo(m), g = b.getMaplibreMap();
    let ok = false; g.on('sourcedata', e => { if (e.tile) ok = true; }); g.on('error', () => {});
    setTimeout(() => { if (m.base === b && !ok && navigator.onLine && m.getSize().x) raster(m); }, 9000);
  } catch { m.base = null; raster(m); }
}
const mkMap = id => {
  const m = L.map(id, {zoomControl: false, maxZoom: 18}).setView([38.4, -0.5], 9);
  m.attributionControl.setPrefix(false); maps.push(m); paint(m); return m;
};
function segments(pts) {          // tramos continuos y cortes
  const solid = [], gaps = []; let cur = [];
  pts.forEach((p, i) => { if (p[3]) { if (cur.length) solid.push(cur); cur = []; if (p[3] === 1 && i) gaps.push([pts[i - 1].slice(0, 2), p.slice(0, 2)]); } cur.push(p.slice(0, 2)); });
  if (cur.length) solid.push(cur);
  return {solid, gaps};
}
let map, dmap, dl, me, glow, line, gapLine, planLine, touched = 0;
if (HAS) {
  map = mkMap('map');
  planLine = L.polyline([], {color: '#6fc3ff', weight: 8, opacity: .8}).addTo(map);
  glow = L.polyline([], {color: '#ff5a40', weight: 16, opacity: .25}).addTo(map);
  line = L.polyline([], {color: '#ff5a40', weight: 6}).addTo(map);
  gapLine = L.polyline([], {color: '#ff5a40', weight: 4, dashArray: '4 10'}).addTo(map);
  me = L.marker([0, 0], {interactive: false, keyboard: false, icon: L.divIcon({className: '', iconSize: [44, 44], html: '<div class="me"><svg viewBox="0 0 28 28"></svg></div>'})});
  map.on('dragstart', () => touched = Date.now());
}
function drawLive() { if (!HAS) return; const s = segments(trip ? trip.pts : []); line.setLatLngs(s.solid); glow.setLatLngs(s.solid); gapLine.setLatLngs(s.gaps); }
function showMe(lat, lon, zoom, head) {
  if (!HAS) return; me.setLatLng([lat, lon]).addTo(map);
  const h = Number.isFinite(head);
  me.getElement().querySelector('svg').innerHTML = h ? `<path transform="rotate(${head} 14 14)" d="M14 2 24 25l-10-5-10 5z" fill="#ff5a40" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>` : '<circle cx="14" cy="14" r="9" fill="#ff5a40" stroke="#fff" stroke-width="3"/>';
  if (Date.now() - touched > 10000) map.setView([lat, lon], zoom || Math.max(map.getZoom(), 15), {animate: true});
}

/* ---------- Conducir ---------- */
let trip = null, pausedAt = 0, watch = null, lock = null, pos = null, lastFix = 0, lastSave = 0;
const say = m => { $('msg').hidden = !m; $('msg').textContent = m || ''; };
const GEOERR = e => e.code === 1 ? 'No tengo permiso para ver tu ubicación.' : 'No encuentro señal GPS. Prueba al aire libre.';
const gps = (s, t) => { if ($('gps').dataset.s !== s) $('gps').dataset.s = s; if ($('gpst').textContent !== t) $('gpst').textContent = t; };
const APP = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
let asked = 0, blocked = false;
function help(kind) {
  if (kind === 'no') { blocked = true; gps('bad', 'Ubicación bloqueada'); }
  $('helpt').textContent = kind === 'no' ? 'El iPhone no me deja ver tu ubicación' : 'El iPhone no responde';
  $('helpb').innerHTML = `${kind === 'no' ? '' : '<p class="soft">No ha llegado ni el permiso ni la posición. Si te ha salido un aviso, acéptalo. Si no, revisa esto:</p>'}
  <ol><li>Abre <b>Ajustes > Privacidad y seguridad > Localización</b> y comprueba que está activada.</li><li>En esa misma lista, entra en <b>Sitios web de Safari</b>.</li><li>Elige <b>Al usar la app</b> y activa <b>Ubicación exacta</b>.</li><li>Cierra Rutas del todo, ábrela y toca <b>Volver a probar</b>.</li></ol>
  ${APP ? `<p><b>¿Sigue igual?</b> Algunas versiones de iOS bloquean la ubicación solo en las apps web instaladas. Abre <b>${esc(location.host + location.pathname)}</b> en Safari y pruébala allí.</p>` : ''}`;
  $('help').hidden = false;
}
function gotFix(acc) { asked = 0; blocked = false; $('help').hidden = true; gps(acc > 60 ? 'bad' : 'ok', acc > 60 ? 'GPS débil' : `GPS, ±${num(acc)} m`); }
function geoFail(e) { asked = 0; if (e.code === 1) help('no'); else gps('bad', 'Sin señal GPS'); }
$('nohelp').onclick = () => $('help').hidden = true;
$('retry').onclick = () => { $('help').hidden = true; if (trip && !pausedAt) { asked = Date.now(); track(); } else $('center').click(); };
$('gps').onclick = () => blocked ? help('no') : $('center').click();
async function keepOn() {
  if (!trip || pausedAt || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock.request('screen'); if (!trip || pausedAt) letOff(); }
  catch { say('No puedo mantener la pantalla encendida. Pon Ajustes > Pantalla y brillo > Bloqueo automático en Nunca durante la ruta.'); }
}
function letOff() { if (lock) lock.release().catch(() => {}); lock = null; }
function track() {
  if (watch != null) navigator.geolocation.clearWatch(watch);
  watch = navigator.geolocation.watchPosition(g => {
    const c = g.coords, now = Date.now(); pos = [c.latitude, c.longitude]; gotFix(c.accuracy);
    if (!trip || pausedAt) return;
    if (!addFix(trip, c.latitude, c.longitude, now, c.speed, c.accuracy)) return;
    lastFix = now;
    const v = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : 0; speedo(v);
    showMe(...pos, 0, v > 5 && c.heading >= 0 ? c.heading : NaN); drawLive(); live();
    if (now - lastSave > 10000) { lastSave = now; saveActive(); }
  }, e => {
    geoFail(e);
    if (e.code === 1 && trip && !trip.pts.length) { trip = null; pausedAt = 0; letOff(); navigator.geolocation.clearWatch(watch); watch = null; store('meta', 'readwrite', s => s.delete('active')).catch(() => {}); ui(); }
  }, {enableHighAccuracy: true, maximumAge: 0, timeout: 30000});
}
function speedo(v) { $('kmh').textContent = num(v < 3 ? 0 : v); $('arc').setAttribute('stroke-dasharray', `${Math.min(100, v / 1.4).toFixed(1)} 200`); }
function live() {
  if (!trip) return;
  $('lkm').textContent = num(trip.dist / 1000, 1); $('lmov').textContent = hms(trip.moving); $('lavg').textContent = num(avg(trip));
}
function ui() {
  $('running').hidden = !trip; $('start').hidden = !!trip;
  $('pause').textContent = pausedAt ? 'Seguir' : 'Pausar'; live();
}
$('start').onclick = () => {
  if (!navigator.geolocation) return say('Este navegador no tiene GPS.');
  trip = newTrip(Date.now()); pausedAt = 0; lastFix = Date.now(); touched = 0;
  speedo(0); say(''); gps('off', 'Buscando GPS…'); asked = Date.now(); track(); keepOn(); drawLive(); ui(); saveActive();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
};
$('pause').onclick = () => {
  if (pausedAt) { trip.paused += Date.now() - pausedAt; pausedAt = 0; trip.brk = 1; track(); keepOn(); }
  else { pausedAt = Date.now(); speedo(0); letOff(); }
  ui(); saveActive();
};
$('stop').onclick = async () => {
  if (!confirm('¿Terminar la ruta?')) return;
  if (pausedAt) { trip.paused += Date.now() - pausedAt; trip.end = Date.now(); } else trip.end = Math.max(trip.end, document.hidden ? 0 : Date.now());
  await finish();
};
async function finish() {
  const t = trip;
  if (t.dist < 50) {
    if (!confirm('Casi no hay recorrido grabado. ¿Descartar esta ruta?')) return;
  } else {
    const h = new Date(t.start).getHours();
    t.name = `Ruta de ${h < 6 || h >= 21 ? 'noche' : h < 13 ? 'mañana' : 'tarde'}`;
    try { await store('trips', 'readwrite', s => s.put(t)); } catch { return say('No he podido guardar la ruta. No cierres la app y vuelve a pulsar Terminar.'); }
  }
  trip = null; pausedAt = 0; letOff(); navigator.geolocation.clearWatch(watch); watch = null;
  await store('meta', 'readwrite', s => s.delete('active')).catch(() => {});
  say(''); drawLive(); ui(); if (t.dist >= 50) open_(t);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveActive(); else if (trip && !pausedAt) { track(); keepOn(); } else if (blocked) $('center').click();
});
setInterval(() => { if (trip && !pausedAt && Date.now() - lastFix > 15000) { $('kmh').textContent = '–'; if (!blocked) gps('bad', 'Sin señal GPS'); } if (asked && Date.now() - asked > 14000) { asked = 0; if ($('help').hidden) help('lento'); } }, 3000);
const locate = () => new Promise((ok, no) => {
  if (!navigator.geolocation) return no({code: 2});
  asked = Date.now(); if (!trip) gps('off', 'Buscando GPS…');
  navigator.geolocation.getCurrentPosition(g => { gotFix(g.coords.accuracy); ok(pos = [g.coords.latitude, g.coords.longitude]); }, e => { geoFail(e); no(e); }, {enableHighAccuracy: true, timeout: 20000, maximumAge: 60000});
});
$('center').onclick = async () => { touched = 0; try { await locate(); showMe(...pos, 15); } catch {} };
$('light').onclick = () => { dark = !dark; maps.forEach(paint); try { localStorage.mapa = dark ? 'n' : 'd'; } catch {} };

/* ---------- Mis rutas ---------- */
function project(pts, w, h, pad) {
  const k = Math.cos(pts[0][0] * Math.PI / 180), xs = pts.map(p => p[1] * k), ys = pts.map(p => -p[0]);
  const min = a => a.reduce((m, v) => v < m ? v : m, Infinity), max = a => a.reduce((m, v) => v > m ? v : m, -Infinity);
  const x0 = min(xs), y0 = min(ys), dx = max(xs) - x0, dy = max(ys) - y0, s = Math.min((w - 2 * pad) / (dx || 1e-9), (h - 2 * pad) / (dy || 1e-9));
  return pts.map((p, i) => [(w - dx * s) / 2 + (xs[i] - x0) * s, (h - dy * s) / 2 + (ys[i] - y0) * s]);
}
function thumb(t) {
  const n = Math.max(1, Math.floor(t.pts.length / 150)), p = project(t.pts.filter((_, i) => i % n === 0 || i === t.pts.length - 1), 360, 130, 20), z = p[p.length - 1], l = p.map(q => q.map(v => v.toFixed(1)).join()).join(' ');
  return `<svg viewBox="0 0 360 130" aria-hidden="true" fill="none" stroke-linejoin="round" stroke-linecap="round"><polyline stroke="#ff5a40" stroke-opacity=".22" stroke-width="13" points="${l}"/><polyline stroke="#ff5a40" stroke-width="4.5" points="${l}"/><circle cx="${p[0][0]}" cy="${p[0][1]}" r="6" fill="#141518" stroke="#fff" stroke-width="3"/><circle cx="${z[0]}" cy="${z[1]}" r="6" fill="#ff5a40" stroke="#fff" stroke-width="3"/></svg>`;
}
let scenes = 0;
function scene(k) {                                         // paisajes dibujados
  const g = 'sky' + ++scenes, f = {
    sierra: '<path fill="#6b3f56" d="M0 96 60 52l40 26 62-54 58 50 44-28 96 58v99H0z"/><path fill="#3d2b45" d="M0 122 70 84l66 30 74-44 70 40 80-26v99H0z"/><path fill="none" stroke="#f7f5f1" stroke-width="3" stroke-dasharray="9 8" d="M150 146c70-8 80-18 40-24s-20-18 40-24"/>',
    costa: '<path fill="#28506e" d="M0 86h360v99H0z"/><path stroke="#ffb27a" stroke-width="3" stroke-linecap="round" d="M222 96h52M232 105h32M240 114h16"/><path fill="#3d2b45" d="M0 60c50-14 90 6 112 26 24 22 60 26 110 60H0z"/><path fill="none" stroke="#f7f5f1" stroke-width="3" stroke-dasharray="9 8" d="M20 80c50 0 70 30 120 60"/>',
    valle: '<path fill="#6b3f56" d="M0 60c80-6 110 40 180 50 70-10 110-60 180-54v120H0z"/><path fill="#3d2b45" d="M0 100c70-4 120 20 180 28 60-8 120-34 180-30v90H0z"/><path fill="#f0c9a8" d="M168 116v-14l8-7 8 7v14zM186 118v-9l7-6 7 6v9z"/><path fill="none" stroke="#f7f5f1" stroke-width="3" stroke-dasharray="9 8" d="M60 146c40-14 70-4 110-22"/>'
  }[k];
  return `<svg class="scene" viewBox="0 0 360 146" aria-hidden="true"><defs><linearGradient id="${g}" x2="0" y2="1"><stop stop-color="#33305a"/><stop offset=".55" stop-color="#b5536a"/><stop offset="1" stop-color="#ff9a62"/></linearGradient></defs><path fill="url(#${g})" d="M0 0h360v146H0z"/><circle cx="248" cy="${k === 'costa' ? 82 : 62}" r="24" fill="#ffd9a0"/>${f}</svg>`;
}
const day = t => new Date(t.start).toLocaleDateString('es-ES', {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'});
let all = [];
async function list() {
  await ready;
  all = (await store('trips', 'readonly', s => s.getAll())).sort((a, b) => b.start - a.start);
  const S = f => all.reduce((a, t) => a + t[f], 0), mins = Math.round(S('moving') / 60000);
  $('sum').innerHTML = all.length ? `<div><b>${all.length}</b><span>${all.length === 1 ? 'ruta' : 'rutas'}</span></div><div><b>${num(S('dist') / 1000)}</b><span>km</span></div><div><b>${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}</b><span>horas al volante</span></div>` : '';
  $('list').innerHTML = all.map(t => `<button class="trip" data-id="${Number(t.id)}">${thumb(t)}<div><b>${esc(t.name)}</b><span>${day(t)}</span><span>${num(t.dist / 1000, 1)} km, ${dur(t.moving)}, ${num(avg(t))} km/h de media</span>${starText('t:' + t.id)}</div></button>`).join('') || `<div class="empty">${scene('sierra')}<div><b>Aquí saldrán tus rutas</b><p>Graba la primera desde Conducir.</p></div></div>`;
}
$('list').onclick = e => { const b = e.target.closest('.trip'); if (b) open_(all.find(t => t.id === +b.dataset.id)); };
let cur = null;
function chart(t) {                                         // velocidad a lo largo de la ruta
  const v = []; let T = 0;
  t.pts.forEach((p, i) => { if (!i || p[3]) return; const q = t.pts[i - 1], dt = (p[2] - q[2]) / 1000; if (dt > 0 && dt < 20) { T += dt; v.push([T, Math.min(250, meters(q, p) / dt * 3.6)]); } });
  if (v.length < 10) return '';
  const N = Math.min(60, Math.floor(v.length / 3)), b = Array.from({length: N}, () => []); v.forEach(([x, y]) => b[Math.min(N - 1, Math.floor(x / T * N))].push(y));
  let last = 0; const m = b.map(a => last = a.length ? a.reduce((x, y) => x + y) / a.length : last), top = Math.max(...m, 20), pts = m.map((y, i) => `${(i / (N - 1) * 360).toFixed(1)},${(104 - y / top * 92).toFixed(1)}`).join(' L');
  return `<h2>Velocidad durante la ruta</h2><svg id="chart" viewBox="0 0 360 110" preserveAspectRatio="none" role="img" aria-label="Gráfica de velocidad"><path d="M0,110 L${pts} L360,110z" fill="#ff5a40" fill-opacity=".2"/><path d="M${pts}" fill="none" stroke="#ff5a40" stroke-width="3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg><p class="soft">De la salida a la llegada. Tramo más rápido: ${num(Math.max(...m))} km/h.</p>`;
}
function open_(t) {
  cur = t; $('detail').hidden = false; $('detail').scrollTop = 0;
  const total = t.end - t.start - t.paused, hh = ms => new Date(ms).toLocaleTimeString('es-ES', {hour: '2-digit', minute: '2-digit'});
  $('dbody').innerHTML = `<h1>${esc(t.name)}</h1><p class="soft">${day(t)}, de ${hh(t.start)} a ${hh(t.end)}</p>
  <div class="nums"><div><b>${num(t.dist / 1000, 1)} km</b><span>recorrido</span></div><div><b>${num(avg(t))} km/h</b><span>velocidad media</span></div><div><b>${hms(t.moving)}</b><span>conduciendo</span></div><div><b>${hms(total - t.moving)}</b><span>parado</span></div></div>
  ${t.gaps ? `<p class="soft">La línea de puntos marca ${dur(t.gaps)} sin GPS. Esa parte va estimada en línea recta.</p>` : ''}
  <h2>¿Qué te pareció?</h2>${jr('t:' + t.id)}
  ${chart(t)}
  <div class="row"><button data-a="img" class="main">Compartir imagen</button></div>
  <div class="row"><button data-a="name">Cambiar nombre</button><button data-a="gpx">Exportar GPX</button></div>
  <div class="row"><button data-a="del">Borrar ruta</button></div>`;
  if (!HAS) return;
  if (!dmap) { dmap = mkMap('dmap'); dl = L.layerGroup().addTo(dmap); }
  dl.clearLayers(); const s = segments(t.pts), a = t.pts[0], z = t.pts[t.pts.length - 1];
  L.polyline(s.solid, {color: '#ff5a40', weight: 16, opacity: .25}).addTo(dl); const full = L.polyline(s.solid, {color: '#ff5a40', weight: 6}).addTo(dl); L.polyline(s.gaps, {color: '#ff5a40', weight: 4, dashArray: '4 10'}).addTo(dl);
  L.circleMarker(a.slice(0, 2), {radius: 8, color: '#fff', weight: 3, fillColor: '#17191b', fillOpacity: 1}).bindTooltip('Salida').addTo(dl);
  L.circleMarker(z.slice(0, 2), {radius: 8, color: '#fff', weight: 3, fillColor: '#ff5a40', fillOpacity: 1}).bindTooltip('Llegada').addTo(dl);
  dmap.invalidateSize(); dmap.fitBounds(full.getBounds(), {paddingTopLeft: [40, 70], paddingBottomRight: [40, 60], animate: false, maxZoom: 17});
}
$('close').onclick = () => { $('detail').hidden = true; list(); };
$('dbody').onclick = async e => {
  const a = e.target.dataset.a, t = cur;
  if (a === 'name') { const n = prompt('Nombre de la ruta', t.name); if (n && n.trim()) { t.name = n.trim().slice(0, 60); await store('trips', 'readwrite', s => s.put(t)); open_(t); } }
  if (a === 'del' && confirm('¿Borrar esta ruta? No se puede deshacer.')) { await store('trips', 'readwrite', s => s.delete(t.id)); delete diary['t:' + t.id]; saveDiary(); $('close').click(); }
  if (a === 'gpx') share(new File([gpx(t)], `ruta-${stamp(t.start)}.gpx`, {type: 'application/gpx+xml'}));
  if (a === 'img') share(picture(t));
};
const stamp = ms => { const d = new Date(ms), p = x => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };
function gpx(t) {
  let s = ''; t.pts.forEach((p, i) => { if (p[3] && i) s += '</trkseg><trkseg>'; s += `<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`; });
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Rutas" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(t.name)}</name><trkseg>${s}</trkseg></trk></gpx>`;
}
function picture(t) {
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1350; const x = c.getContext('2d'), F = 'ui-rounded,-apple-system,system-ui,sans-serif';
  x.fillStyle = '#17191b'; x.fillRect(0, 0, 1080, 1350);
  const q = project(t.pts, 1080, 850, 90); x.strokeStyle = '#ff5a40'; x.lineWidth = 14; x.lineJoin = x.lineCap = 'round'; x.beginPath();
  q.forEach((p, i) => i && t.pts[i][3] !== 2 ? x.lineTo(...p) : x.moveTo(...p)); x.stroke();
  x.fillStyle = '#f6f5f2'; x.font = `800 64px ${F}`; x.fillText(t.name, 80, 960, 920); x.fillStyle = '#b4b7b9'; x.font = `400 36px ${F}`; x.fillText(day(t), 80, 1015);
  [[num(t.dist / 1000, 1), 'km'], [hms(t.moving), 'conduciendo'], [num(avg(t)), 'km/h de media']].forEach(([a, b], i) => { x.fillStyle = '#f6f5f2'; x.font = `800 80px ${F}`; x.fillText(a, 80 + i * 320, 1170, 290); x.fillStyle = '#b4b7b9'; x.font = `400 34px ${F}`; x.fillText(b, 80 + i * 320, 1225, 290); });
  const b = atob(c.toDataURL('image/png').split(',')[1]), u = Uint8Array.from(b, k => k.charCodeAt(0));
  return new File([u], `ruta-${stamp(t.start)}.png`, {type: 'image/png'});
}
async function share(f) {
  if (navigator.canShare && navigator.canShare({files: [f]})) { try { await navigator.share({files: [f]}); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$('backup').onclick = () => share(new File([JSON.stringify({app: 'rutas', trips: all, diario: diary})], `rutas-copia-${stamp(Date.now())}.json`, {type: 'application/json'}));
$('restore').onclick = () => $('restorefile').click();
$('restorefile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()), ok = j.trips.filter(t => ['id', 'start', 'end', 'dist', 'moving', 'paused'].every(k => Number.isFinite(t[k])) && Array.isArray(t.pts) && t.pts.length && t.pts.every(p => Array.isArray(p) && p.length >= 3 && p.every(Number.isFinite)));
    await store('trips', 'readwrite', s => { ok.forEach(t => s.put({...t, gaps: +t.gaps || 0, name: String(t.name)})); }); 
    for (const [id, d] of Object.entries(j.diario || {})) if (/^[rpt]:/.test(id) && d && typeof d === 'object') diary[id] = {n: String(d.n || ''), at: Array.isArray(d.at) && d.at.length === 2 && d.at.every(Number.isFinite) ? d.at : undefined, done: !!d.done, date: +d.date || Date.now(), stars: Math.min(5, Math.max(0, d.stars | 0)), note: String(d.note || '').slice(0, 2000)};
    await saveDiary(); drawIdeas(); await list(); alert(`Rutas recuperadas: ${ok.length}`);
  } catch { alert('Ese archivo no es una copia de Rutas.'); }
};

/* ---------- Diario: hecha, estrellas y reseña ---------- */
let diary = {}; const info = {}, editing = {};
const ready = store('meta', 'readonly', s => s.get('diario')).then(d => { diary = d || {}; }).catch(() => {});
const saveDiary = () => store('meta', 'readwrite', s => s.put(diary, 'diario')).catch(() => alert('No he podido guardar el cambio. Revisa el espacio libre del iPhone.'));
const STAR = '<svg class="ic" viewBox="0 0 24 24"><path d="M12 3l2.800 5.800 6.200.9-4.500 4.400 1.100 6.300L12 17.400l-5.600 3 1.100-6.300L3 9.700l6.200-.9z"/></svg>'.replace(/(\.\d)00/g, '$1');
const CHECK = '<svg class="ic" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.500 4.500L19 7.500"/></svg>'.replace(/(\.\d)00/g, '$1');
const isTrip = id => id.startsWith('t:');
function jrHTML(id) {
  const d = diary[id] || {}, open = isTrip(id) || d.done;
  return (isTrip(id) ? '' : `<button class="tickb" data-j="done" aria-pressed="${!!d.done}">${CHECK}${d.done ? `Hecha el ${new Date(d.date).toLocaleDateString('es-ES', {day: 'numeric', month: 'short', year: 'numeric'})}` : 'Marcar como hecha'}</button>`) + (!open ? '' :
    `<div class="stars" role="group" aria-label="Tu puntuación">${[1, 2, 3, 4, 5].map(n => `<button data-j="star" data-n="${n}" aria-label="${n} ${n === 1 ? 'estrella' : 'estrellas'}" aria-pressed="${n <= (d.stars || 0)}">${STAR}</button>`).join('')}</div>` +
    (editing[id] != null ? `<textarea rows="4" maxlength="2000" aria-label="Tu reseña" placeholder="¿Te gustó? ¿Volverías? ¿Dónde aparcaste?">${esc(editing[id])}</textarea><div class="row"><button data-j="cancel">Cancelar</button><button data-j="save" class="main">Guardar reseña</button></div>`
      : d.note ? `<p class="note">${esc(d.note)}</p><button data-j="edit">Editar reseña</button>` : '<button data-j="edit">Escribir reseña</button>'));
}
const jr = id => `<div class="jr" data-id="${esc(id)}">${jrHTML(id)}</div>`;
function redraw(id) {
  document.querySelectorAll('.jr').forEach(el => { if (el.dataset.id !== id) return; el.innerHTML = jrHTML(id); const c = el.closest('.idea'); if (c) c.classList.toggle('done', !!(diary[id] && diary[id].done)); });
}
document.addEventListener('input', e => { const b = e.target.closest('.jr'); if (b) editing[b.dataset.id] = e.target.value; });
document.addEventListener('click', e => {
  const b = e.target.closest('[data-j]'); if (!b) return;
  const id = b.closest('.jr').dataset.id, a = b.dataset.j, d = {...info[id], ...diary[id]};
  if (a === 'edit') { editing[id] = d.note || ''; redraw(id); const t = document.querySelector(`.jr[data-id="${CSS.escape(id)}"] textarea`); if (t) t.focus(); return; }
  if (a === 'cancel') { delete editing[id]; return redraw(id); }
  if (a === 'done') { d.done = !d.done; if (d.done) d.date = Date.now(); delete editing[id]; }
  if (a === 'star') d.stars = d.stars === +b.dataset.n ? 0 : +b.dataset.n;
  if (a === 'save') { d.note = (editing[id] || '').trim(); delete editing[id]; }
  diary[id] = d; saveDiary(); redraw(id); if (a === 'done') { drawVisited(); drawFilter(); }
});
const starText = id => { const n = (diary[id] || {}).stars; return n ? `<span class="mini" role="img" aria-label="${n} de 5 estrellas">${STAR.repeat(n)}</span>` : ''; };

/* ---------- Fotos de Wikimedia Commons ---------- */
const COMMONS = 'https://commons.wikimedia.org/w/api.php?origin=*&action=query&format=json&prop=imageinfo&iiprop=url%7Cmime%7Cextmetadata&iiextmetadatafilter=Artist%7CLicenseShortName&iiurlwidth=960';
async function commons(q) {
  const j = await (await fetch(COMMONS + q)).json();
  return Object.values((j.query || {}).pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0)).filter(p => p.imageinfo && p.imageinfo[0].mime === 'image/jpeg').map(p => {
    const i = p.imageinfo[0], m = i.extmetadata || {}, v = k => m[k] ? new DOMParser().parseFromString(m[k].value, 'text/html').body.textContent.trim().replace(/\s+/g, ' ').slice(0, 50) : '';
    return {t: p.title.replace(/^File:/, ''), u: i.thumburl, w: i.thumbwidth / i.thumbheight, a: v('Artist') || 'Autor desconocido', l: v('LicenseShortName'), p: i.descriptionurl};
  });
}
let fixed;                                                  // las fotos elegidas de las rutas, en una sola petición
const routePics = () => fixed = fixed || (async () => {
  try { const c = JSON.parse(localStorage.fotos3); if (c.length) return c; } catch {}
  const r = await commons('&titles=' + encodeURIComponent(ROUTES.flatMap(r => r.f).map(f => 'File:' + f).join('|')));
  try { localStorage.fotos3 = JSON.stringify(r); } catch {} return r;
})().catch(e => { fixed = null; throw e; });
const near = {};
const placePics = at => near[at] = near[at] || commons(`&generator=geosearch&ggscoord=${at.replace(',', '%7C')}&ggsradius=1000&ggsnamespace=6&ggslimit=15`).then(r => r.filter(f => f.w > 1 && f.w < 3).slice(0, 4)).catch(e => { delete near[at]; throw e; });
const gallery = f => f.map(x => `<figure><img src="${esc(x.u)}" alt="${esc(x.t.replace(/\.\w+$/, ''))}" decoding="async"><figcaption><a href="${esc(x.p)}" target="_blank" rel="noopener">${esc(x.a)}${x.l ? ', ' + esc(x.l) : ''}</a></figcaption></figure>`).join('');
const seer = new IntersectionObserver(es => es.forEach(async e => {
  if (!e.isIntersecting) return; const el = e.target; seer.unobserve(el);
  try {
    const f = el.dataset.r ? (r => ROUTES[el.dataset.r].f.map(n => r.find(x => x.t === n)).filter(Boolean))(await routePics()) : await placePics(el.dataset.at);
    if (!f.length) { if (!el.dataset.r) el.remove(); return; }
    el.innerHTML = gallery(f); el.classList.add('pics');
    el.querySelectorAll('img').forEach(i => i.onerror = () => { const g = i.closest('figure'); g.remove(); if (!el.children.length) { el.classList.remove('pics'); if (el.dataset.r) el.innerHTML = scene(ROUTES[el.dataset.r].k); } });
  } catch { if (!el.dataset.r) el.remove(); }
}), {rootMargin: '300px'});
const watchPics = box => box.querySelectorAll('[data-pic]').forEach(el => seer.observe(el));

/* ---------- Ideas ---------- */
const KINDS = [['Miradores', '["tourism"="viewpoint"]'], ['Playas y calas', '["natural"="beach"]'], ['Castillos', '["historic"="castle"]'], ['Puertos de montaña', '["mountain_pass"="yes"]'], ['Cascadas', '["waterway"="waterfall"]'], ['Pueblos', '["place"="village"]']];
const DISTS = [['Cerca', 3, 20], ['Media tarde', 20, 45], ['Lejos', 45, 80]];
const ROUTES = [
  {n: 'Coll de Rates', f: ["Coll de Rates.jpg", "Coll de Rates 1.jpg"], k: 'sierra', d: 'Puerto de curvas entre Tàrbena y Parcent, con vistas a la Marina Alta.', p: ["Callosa d'en Sarrià", 'Tàrbena', 'Parcent', 'Xaló']},
  {n: 'Guadalest y la sierra de Aitana', f: ["Embalse de Guadalest, 2014-04-21.jpg", "Embalse de Guadalest, Alicante, España, 2023-01-21, DD 24.jpg"], k: 'sierra', d: 'Subes por el valle de Guadalest y bajas por el puerto de Tudons hacia Sella.', p: ['El Castell de Guadalest', 'Confrides', 'Alcoleja', 'Sella', 'Villajoyosa']},
  {n: 'La Carrasqueta', f: ["Port de la Carrasqueta.jpg", "Sierra de la Carrasqueta.jpg"], k: 'sierra', d: 'La carretera antigua de Xixona a Alcoi, por el puerto y no por la autovía.', p: ['Xixona', 'La Torre de les Maçanes', 'Alcoi']},
  {n: 'Costa de la Marina', f: ["Calpe mit dem Peñón de Ifach - 52300363956.jpg", "Peñón de Ifach, Calpe, España, 2014-07-01, DD 14.JPG", "Altea Balcony (28865056100).jpg"], k: 'costa', d: 'De Altea a Xàbia pegado al mar, pasando por Calp y Moraira.', p: ['Altea', 'Calp', 'Moraira', 'Xàbia']},
  {n: 'La Vall de Gallinera', f: ["La Vall de Gallinera des de la Foradà.JPG", "Vall de Gallinera.JPG"], k: 'valle', d: 'Carretera de valle entre pueblos pequeños. Tramos estrechos, mejor de día.', p: ['Pego', 'Benirrama', 'Benissili', 'Planes']},
  {n: 'Santa Pola por la costa', f: ["El faro de Santa Pola - panoramio.jpg", "Faro de Santa Pola.jpg"], k: 'costa', d: 'Corta y llana, buena para una vuelta de noche.', p: ['Urbanova, Alicante', 'Los Arenales del Sol, Elche', 'Santa Pola']}
];
let kind = 0, dist = 0, found = [], cache = {};
const chips = (id, arr, get, set) => { const el = $(id), draw = () => el.innerHTML = arr.map((k, i) => `<button data-i="${i}" aria-pressed="${i === get()}">${k[0]}${k.length > 2 ? `, ${k[1]} a ${k[2]} km` : ''}</button>`).join(''); el.onclick = e => { if (e.target.dataset.i) { set(+e.target.dataset.i); draw(); } }; draw(); };
chips('kinds', KINDS, () => kind, i => kind = i); chips('dists', DISTS, () => dist, i => dist = i);
async function overpass(q) {
  for (const u of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    const c = new AbortController(), to = setTimeout(() => c.abort(), 25000);
    try { const r = await fetch(u, {method: 'POST', body: new URLSearchParams({data: q}), signal: c.signal}); if (r.ok) return (await r.json()).elements; } catch {} finally { clearTimeout(to); }
  }
  throw new Error('red');
}
$('surprise').onclick = async () => {
  const b = $('surprise'), m = $('imsg'); b.disabled = true; m.textContent = 'Buscando sitios…';
  try {
    const at = await locate(), [, lo, hi] = DISTS[dist], key = [kind, dist, at[0].toFixed(1), at[1].toFixed(1)].join();
    if (!cache[key]) cache[key] = await overpass(`[out:json][timeout:20];nwr${KINDS[kind][1]}["name"]["access"!~"private|no"](around:${hi * 1000},${at[0]},${at[1]});out tags center 1500;`);
    const seen = new Set();
    found = cache[key].map(e => ({n: e.tags.name, at: e.center ? [e.center.lat, e.center.lon] : [e.lat, e.lon]})).map(p => ({...p, km: meters(at, p.at) / 1000}))
      .filter(p => p.km >= lo && p.km <= hi && !seen.has(p.n) && seen.add(p.n)).map(p => [Math.random() + ((diary[pid(p)] || {}).done ? 1 : 0), p]).sort((x, y) => x[0] - y[0]).slice(0, 4).map(x => x[1]);
    m.textContent = found.length ? 'Pulsa otra vez para ver sitios distintos.' : 'No hay nada de ese tipo a esa distancia. Prueba con otra.';
    $('places').innerHTML = found.map((p, i) => placeCard(p, 'p', i, `A ${num(p.km)} km en línea recta`)).join(''); watchPics($('places'));
  } catch (e) { m.textContent = e.code ? GEOERR(e) : 'El buscador de sitios no responde. Inténtalo en un minuto.'; }
  b.disabled = false;
};
const gmaps = p => `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(p[p.length - 1])}${p.length > 1 ? '&waypoints=' + encodeURIComponent(p.slice(0, -1).join('|')) : ''}`;
const btns = (k, i, url) => `<div class="row"><button data-k="${k}" data-i="${i}">Ver aquí</button><a class="btn" target="_blank" rel="noopener" href="${esc(url)}">Google Maps</a></div>`;
const full = q => q.includes(',') ? q : q + ', Alicante';
const TICK = `<span class="tick">${CHECK}Hecha</span>`;
const pid = p => `p:${p.n}@${p.at.map(x => x.toFixed(4)).join()}`;
function placeCard(p, k, i, sub) {
  const id = pid(p); info[id] = {n: p.n, at: p.at};
  return `<div class="idea${(diary[id] || {}).done ? ' done' : ''}">${TICK}<div class="ph" data-pic data-at="${esc(p.at.join())}"></div><div><b>${esc(p.n)}</b><p>${sub}</p>${jr(id)}${btns(k, i, gmaps([p.at.join()]))}</div></div>`;
}
let visited = [], show = 0;
function drawVisited() {
  visited = Object.entries(diary).filter(([id, d]) => id.startsWith('p:') && d.done && Array.isArray(d.at)).map(([, d]) => d).sort((a, b) => b.date - a.date);
  $('visith').hidden = !visited.length; $('visited').innerHTML = visited.map((p, i) => placeCard(p, 'v', i, 'Ya has estado')).join(''); watchPics($('visited'));
}
function drawFilter() {
  const done = ROUTES.map(r => !!(diary['r:' + r.n] || {}).done), n = done.filter(Boolean).length;
  $('rcount').textContent = `${n} de ${ROUTES.length} hechas`;
  $('filter').innerHTML = ['Todas', 'Por hacer', 'Hechas'].map((t, i) => `<button data-i="${i}" aria-pressed="${i === show}">${t}</button>`).join('');
  [...$('routes').children].forEach((c, i) => c.hidden = show === 1 ? done[i] : show === 2 ? !done[i] : false);
}
$('filter').onclick = e => { if (e.target.dataset.i) { show = +e.target.dataset.i; drawFilter(); } };
function drawIdeas() {
  $('routes').innerHTML = ROUTES.map((r, i) => { const id = 'r:' + r.n; info[id] = {n: r.n}; return `<div class="idea${(diary[id] || {}).done ? ' done' : ''}">${TICK}<div data-pic data-r="${i}">${scene(r.k)}</div><div><b>${esc(r.n)}</b><p>${esc(r.d)}</p>${jr(id)}${btns('r', i, gmaps(r.p.map(full)))}</div></div>`; }).join('');
  watchPics($('routes')); drawVisited(); drawFilter();
}
ready.then(drawIdeas);
const wait = ms => new Promise(r => setTimeout(r, ms));
async function geocode(q) {
  const k = 'geo:' + q; try { if (localStorage[k]) return JSON.parse(localStorage[k]); } catch {}
  const r = await (await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=es&q=' + encodeURIComponent(q))).json(); await wait(1100);
  if (!r[0]) throw new Error('sitio'); const p = [+r[0].lat, +r[0].lon]; try { localStorage[k] = JSON.stringify(p); } catch {} return p;
}
$('ideas').addEventListener('click', async e => {
  const {k, i} = e.target.dataset; if (!k) return;
  const b = e.target; b.disabled = true; b.textContent = 'Calculando…';
  try {
    const at = await locate(), pl = k === 'p' ? found[i] : k === 'v' ? visited[i] : null, stops = pl ? [pl.at] : []; if (k === 'r') for (const q of ROUTES[i].p) stops.push(await geocode(full(q)));
    const j = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${[at, ...stops].map(p => p[1].toFixed(5) + ',' + p[0].toFixed(5)).join(';')}?overview=full&geometries=geojson`)).json(), r = j.routes[0];
    planLine.setLatLngs(r.geometry.coordinates.map(c => [c[1], c[0]])); $('noplan').hidden = false; go('drive'); touched = Date.now();
    map.fitBounds(planLine.getBounds(), {padding: [30, 30]}); say(`${pl ? pl.n : ROUTES[i].n}: ${num(r.distance / 1000)} km de ida, ${dur(r.duration * 1000)}. Sigue la línea azul.`);
  } catch (x) { $('imsg').textContent = x.code ? GEOERR(x) : 'No he podido calcular la ruta. Prueba con Google Maps.'; $('imsg').scrollIntoView({block: 'center'}); }
  b.disabled = false; b.textContent = 'Ver aquí';
});
$('noplan').onclick = () => { planLine.setLatLngs([]); $('noplan').hidden = true; say(''); };

/* ---------- Navegación y arranque ---------- */
function go(v) {
  for (const s of ['drive', 'trips', 'ideas']) $(s).hidden = s !== v;
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (v === 'drive' && HAS) map.invalidateSize(); if (v === 'trips') list();
}
$('nav').onclick = e => { const b = e.target.closest('button'); if (b) go(b.dataset.v); };
if (HAS) new ResizeObserver(() => map.invalidateSize()).observe($('map'));
(async () => {
  try {
    const a = await store('meta', 'readonly', s => s.get('active'));
    if (a && a.trip) {                                   // la app se cerró a media ruta
      trip = a.trip; pausedAt = a.pausedAt; lastFix = Date.now(); drawLive(); ui();
      if (confirm('Tenías una ruta a medias. ¿Seguir grabándola? Si cancelas, la guardo como está.')) { if (!pausedAt) { track(); keepOn(); } }
      else await finish();
    }
  } catch { say('No puedo guardar rutas aquí. ¿Estás en navegación privada?'); }
  if (!HAS) say('El mapa no ha cargado, pero la ruta se graba igual.');
  try { if ((await navigator.permissions.query({name: 'geolocation'})).state === 'granted' && !trip) $('center').click(); } catch {}
  setInterval(() => { if (trip && !pausedAt) live(); }, 1000);
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
