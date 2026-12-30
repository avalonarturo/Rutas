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
const HAS = typeof L !== 'undefined';
const mkMap = id => {
  const m = L.map(id, {zoomControl: false}).setView([38.4, -0.5], 9);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(m);
  return m;
};
function segments(pts) {          // tramos continuos y cortes
  const solid = [], gaps = []; let cur = [];
  pts.forEach((p, i) => { if (p[3]) { if (cur.length) solid.push(cur); cur = []; if (p[3] === 1 && i) gaps.push([pts[i - 1].slice(0, 2), p.slice(0, 2)]); } cur.push(p.slice(0, 2)); });
  if (cur.length) solid.push(cur);
  return {solid, gaps};
}
let map, dmap, dl, me, line, gapLine, planLine, touched = 0;
if (HAS) {
  map = mkMap('map');
  planLine = L.polyline([], {color: '#6fc3ff', weight: 7, opacity: .75}).addTo(map);
  line = L.polyline([], {color: '#ff5a40', weight: 6}).addTo(map);
  gapLine = L.polyline([], {color: '#ff5a40', weight: 4, dashArray: '4 10'}).addTo(map);
  me = L.circleMarker([0, 0], {radius: 9, color: '#fff', weight: 3, fillColor: '#ff5a40', fillOpacity: 1});
  map.on('dragstart', () => touched = Date.now());
}
function drawLive() { if (!HAS) return; const s = segments(trip ? trip.pts : []); line.setLatLngs(s.solid); gapLine.setLatLngs(s.gaps); }
function showMe(lat, lon, zoom) { if (!HAS) return; me.setLatLng([lat, lon]).addTo(map); if (Date.now() - touched > 10000) map.setView([lat, lon], zoom || Math.max(map.getZoom(), 15), {animate: true}); }

/* ---------- Conducir ---------- */
let trip = null, pausedAt = 0, watch = null, lock = null, pos = null, lastFix = 0, lastSave = 0;
const say = m => { $('msg').hidden = !m; $('msg').textContent = m || ''; };
const GEOERR = e => e.code === 1 ? 'Sin permiso de ubicación. Actívalo en Ajustes > Privacidad y seguridad > Localización > Sitios web de Safari.' : 'Buscando señal GPS…';
async function keepOn() {
  if (!trip || pausedAt || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock.request('screen'); if (!trip || pausedAt) letOff(); }
  catch { say('No puedo mantener la pantalla encendida. Pon Ajustes > Pantalla y brillo > Bloqueo automático en Nunca durante la ruta.'); }
}
function letOff() { if (lock) lock.release().catch(() => {}); lock = null; }
function track() {
  if (watch != null) navigator.geolocation.clearWatch(watch);
  watch = navigator.geolocation.watchPosition(g => {
    const c = g.coords, now = Date.now(); pos = [c.latitude, c.longitude];
    if (!trip || pausedAt) return;
    if (!addFix(trip, c.latitude, c.longitude, now, c.speed, c.accuracy)) { if (now - lastFix > 8000) say('Señal GPS débil, esperando…'); return; }
    if ($('msg').textContent.includes('GPS')) say('');
    lastFix = now;
    const v = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : 0; $('kmh').textContent = num(v < 3 ? 0 : v);
    showMe(...pos); drawLive(); live();
    if (now - lastSave > 10000) { lastSave = now; saveActive(); }
  }, e => say(GEOERR(e)), {enableHighAccuracy: true, maximumAge: 0, timeout: 30000});
}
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
  $('kmh').textContent = '0'; say('Buscando señal GPS…'); track(); keepOn(); drawLive(); ui(); saveActive();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
};
$('pause').onclick = () => {
  if (pausedAt) { trip.paused += Date.now() - pausedAt; pausedAt = 0; trip.brk = 1; track(); keepOn(); }
  else { pausedAt = Date.now(); $('kmh').textContent = '0'; letOff(); }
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
  if (document.hidden) saveActive(); else if (trip && !pausedAt) { track(); keepOn(); }
});
setInterval(() => { if (trip && !pausedAt && Date.now() - lastFix > 15000) { $('kmh').textContent = '–'; say('Sin señal GPS desde hace un rato…'); } }, 5000);
const locate = () => new Promise((ok, no) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(g => ok(pos = [g.coords.latitude, g.coords.longitude]), no, {enableHighAccuracy: true, timeout: 15000, maximumAge: 60000}) : no({code: 2}));
$('center').onclick = async () => { touched = 0; try { await locate(); showMe(...pos, 15); } catch (e) { say(GEOERR(e)); } };
$('light').onclick = () => { const n = document.body.classList.toggle('night'); $('light').textContent = n ? 'Mapa claro' : 'Mapa oscuro'; try { localStorage.mapa = n ? 'n' : 'd'; } catch {} };
try { if (localStorage.mapa === 'd') $('light').click(); } catch {}

/* ---------- Mis rutas ---------- */
function project(pts, w, h, pad) {
  const k = Math.cos(pts[0][0] * Math.PI / 180), xs = pts.map(p => p[1] * k), ys = pts.map(p => -p[0]);
  const min = a => a.reduce((m, v) => v < m ? v : m, Infinity), max = a => a.reduce((m, v) => v > m ? v : m, -Infinity);
  const x0 = min(xs), y0 = min(ys), dx = max(xs) - x0, dy = max(ys) - y0, s = Math.min((w - 2 * pad) / (dx || 1e-9), (h - 2 * pad) / (dy || 1e-9));
  return pts.map((p, i) => [(w - dx * s) / 2 + (xs[i] - x0) * s, (h - dy * s) / 2 + (ys[i] - y0) * s]);
}
function thumb(t) {
  const n = Math.max(1, Math.floor(t.pts.length / 80)), p = t.pts.filter((_, i) => i % n === 0 || i === t.pts.length - 1);
  return `<svg viewBox="0 0 76 64" aria-hidden="true"><polyline fill="none" stroke="#ff5a40" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${project(p, 76, 64, 5).map(q => q.map(v => v.toFixed(1)).join()).join(' ')}"/></svg>`;
}
const day = t => new Date(t.start).toLocaleDateString('es-ES', {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'});
let all = [];
async function list() {
  all = (await store('trips', 'readonly', s => s.getAll())).sort((a, b) => b.start - a.start);
  $('totals').textContent = all.length ? `${all.length} ${all.length === 1 ? 'ruta' : 'rutas'}, ${num(all.reduce((s, t) => s + t.dist, 0) / 1000)} km y ${dur(all.reduce((s, t) => s + t.moving, 0))} al volante` : 'Aún no hay ninguna. Cuando termines la primera, aparecerá aquí.';
  $('list').innerHTML = all.map(t => `<button class="item" data-id="${Number(t.id)}">${thumb(t)}<div><b>${esc(t.name)}</b><span>${day(t)}<br>${num(t.dist / 1000, 1)} km, ${dur(t.moving)}, ${num(avg(t))} km/h</span></div></button>`).join('');
}
$('list').onclick = e => { const b = e.target.closest('.item'); if (b) open_(all.find(t => t.id === +b.dataset.id)); };
let cur = null;
function open_(t) {
  cur = t; $('detail').hidden = false; $('detail').scrollTop = 0;
  const total = t.end - t.start - t.paused, hh = ms => new Date(ms).toLocaleTimeString('es-ES', {hour: '2-digit', minute: '2-digit'});
  $('dbody').innerHTML = `<h1>${esc(t.name)}</h1><p class="soft">${day(t)}, de ${hh(t.start)} a ${hh(t.end)}</p>
  <div class="nums"><div><b>${num(t.dist / 1000, 1)} km</b><span>recorrido</span></div><div><b>${num(avg(t))} km/h</b><span>velocidad media</span></div><div><b>${hms(t.moving)}</b><span>conduciendo</span></div><div><b>${hms(total - t.moving)}</b><span>parado</span></div></div>
  ${t.gaps ? `<p class="soft">La línea de puntos marca ${dur(t.gaps)} sin GPS. Esa parte va estimada en línea recta.</p>` : ''}
  <div class="row"><button data-a="img" class="main">Compartir imagen</button></div>
  <div class="row"><button data-a="name">Cambiar nombre</button><button data-a="gpx">Exportar GPX</button></div>
  <div class="row"><button data-a="del">Borrar ruta</button></div>`;
  if (!HAS) return;
  if (!dmap) { dmap = mkMap('dmap'); dl = L.layerGroup().addTo(dmap); }
  dl.clearLayers(); const s = segments(t.pts), a = t.pts[0], z = t.pts[t.pts.length - 1];
  const full = L.polyline(s.solid, {color: '#ff5a40', weight: 6}).addTo(dl); L.polyline(s.gaps, {color: '#ff5a40', weight: 4, dashArray: '4 10'}).addTo(dl);
  L.circleMarker(a.slice(0, 2), {radius: 8, color: '#fff', weight: 3, fillColor: '#17191b', fillOpacity: 1}).bindTooltip('Salida').addTo(dl);
  L.circleMarker(z.slice(0, 2), {radius: 8, color: '#fff', weight: 3, fillColor: '#ff5a40', fillOpacity: 1}).bindTooltip('Llegada').addTo(dl);
  dmap.invalidateSize(); dmap.fitBounds(full.getBounds(), {padding: [36, 36], animate: false, maxZoom: 17});
}
$('close').onclick = () => { $('detail').hidden = true; list(); };
$('dbody').onclick = async e => {
  const a = e.target.dataset.a, t = cur;
  if (a === 'name') { const n = prompt('Nombre de la ruta', t.name); if (n && n.trim()) { t.name = n.trim().slice(0, 60); await store('trips', 'readwrite', s => s.put(t)); open_(t); } }
  if (a === 'del' && confirm('¿Borrar esta ruta? No se puede deshacer.')) { await store('trips', 'readwrite', s => s.delete(t.id)); $('close').click(); }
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
$('backup').onclick = () => share(new File([JSON.stringify({app: 'rutas', trips: all})], `rutas-copia-${stamp(Date.now())}.json`, {type: 'application/json'}));
$('restore').onclick = () => $('restorefile').click();
$('restorefile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()), ok = j.trips.filter(t => ['id', 'start', 'end', 'dist', 'moving', 'paused'].every(k => Number.isFinite(t[k])) && Array.isArray(t.pts) && t.pts.length && t.pts.every(p => Array.isArray(p) && p.length >= 3 && p.every(Number.isFinite)));
    await store('trips', 'readwrite', s => { ok.forEach(t => s.put({...t, gaps: +t.gaps || 0, name: String(t.name)})); }); await list(); alert(`Rutas recuperadas: ${ok.length}`);
  } catch { alert('Ese archivo no es una copia de Rutas.'); }
};

/* ---------- Ideas ---------- */
const KINDS = [['Miradores', '["tourism"="viewpoint"]'], ['Playas y calas', '["natural"="beach"]'], ['Castillos', '["historic"="castle"]'], ['Puertos de montaña', '["mountain_pass"="yes"]'], ['Cascadas', '["waterway"="waterfall"]'], ['Pueblos', '["place"="village"]']];
const DISTS = [['Cerca', 3, 20], ['Media tarde', 20, 45], ['Lejos', 45, 80]];
const ROUTES = [
  {n: 'Coll de Rates', d: 'Puerto de curvas entre Tàrbena y Parcent, con vistas a la Marina Alta.', p: ["Callosa d'en Sarrià", 'Tàrbena', 'Parcent', 'Xaló']},
  {n: 'Guadalest y la sierra de Aitana', d: 'Subes por el valle de Guadalest y bajas por el puerto de Tudons hacia Sella.', p: ['El Castell de Guadalest', 'Confrides', 'Alcoleja', 'Sella', 'Villajoyosa']},
  {n: 'La Carrasqueta', d: 'La carretera antigua de Xixona a Alcoi, por el puerto y no por la autovía.', p: ['Xixona', 'La Torre de les Maçanes', 'Alcoi']},
  {n: 'Costa de la Marina', d: 'De Altea a Xàbia pegado al mar, pasando por Calp y Moraira.', p: ['Altea', 'Calp', 'Moraira', 'Xàbia']},
  {n: 'La Vall de Gallinera', d: 'Carretera de valle entre pueblos pequeños. Tramos estrechos, mejor de día.', p: ['Pego', 'Benirrama', 'Benissili', 'Planes']},
  {n: 'Santa Pola por la costa', d: 'Corta y llana, buena para una vuelta de noche.', p: ['Urbanova, Alicante', 'Los Arenales del Sol, Elche', 'Santa Pola']}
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
      .filter(p => p.km >= lo && p.km <= hi && !seen.has(p.n) && seen.add(p.n)).map(p => [Math.random(), p]).sort((x, y) => x[0] - y[0]).slice(0, 4).map(x => x[1]);
    m.textContent = found.length ? 'Pulsa otra vez para ver sitios distintos.' : 'No hay nada de ese tipo a esa distancia. Prueba con otra.';
    $('places').innerHTML = found.map((p, i) => `<div class="idea"><b>${esc(p.n)}</b><p>A ${num(p.km)} km en línea recta</p>${btns('p', i, gmaps([p.at.join()]))}</div>`).join('');
  } catch (e) { m.textContent = e.code ? GEOERR(e) : 'El buscador de sitios no responde. Inténtalo en un minuto.'; }
  b.disabled = false;
};
const gmaps = p => `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(p[p.length - 1])}${p.length > 1 ? '&waypoints=' + encodeURIComponent(p.slice(0, -1).join('|')) : ''}`;
const btns = (k, i, url) => `<div class="row"><button data-k="${k}" data-i="${i}">Ver aquí</button><a class="btn" target="_blank" rel="noopener" href="${esc(url)}">Google Maps</a></div>`;
const full = q => q.includes(',') ? q : q + ', Alicante';
$('routes').innerHTML = ROUTES.map((r, i) => `<div class="idea"><b>${esc(r.n)}</b><p>${esc(r.d)}</p>${btns('r', i, gmaps(r.p.map(full)))}</div>`).join('');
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
    const at = await locate(), stops = k === 'p' ? [found[i].at] : []; if (k === 'r') for (const q of ROUTES[i].p) stops.push(await geocode(full(q)));
    const j = await (await fetch(`https://router.project-osrm.org/route/v1/driving/${[at, ...stops].map(p => p[1].toFixed(5) + ',' + p[0].toFixed(5)).join(';')}?overview=full&geometries=geojson`)).json(), r = j.routes[0];
    planLine.setLatLngs(r.geometry.coordinates.map(c => [c[1], c[0]])); $('noplan').hidden = false; go('drive'); touched = Date.now();
    map.fitBounds(planLine.getBounds(), {padding: [30, 30]}); say(`${k === 'p' ? found[i].n : ROUTES[i].n}: ${num(r.distance / 1000)} km de ida, ${dur(r.duration * 1000)}. Sigue la línea azul.`);
  } catch (x) { $('imsg').textContent = x.code ? GEOERR(x) : 'No he podido calcular la ruta. Prueba con Google Maps.'; $('imsg').scrollIntoView({block: 'center'}); }
  b.disabled = false; b.textContent = 'Ver aquí';
});
$('noplan').onclick = () => { planLine.setLatLngs([]); $('noplan').hidden = true; say(''); };

/* ---------- Navegación y arranque ---------- */
function go(v) {
  for (const s of ['drive', 'trips', 'ideas']) $(s).hidden = s !== v;
  $('mapbtns').hidden = v !== 'drive';
  document.querySelectorAll('nav button').forEach(b => b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (v === 'drive' && HAS) map.invalidateSize(); if (v === 'trips') list();
}
$('nav').onclick = e => e.target.dataset.v && go(e.target.dataset.v);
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
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
