import { haversine, projector, nearestOnFlat, pointInPolygon, offset, fmtDist, fmtMin } from './js/geo.js';
import { parseInput } from './js/input.js';
import * as svc from './js/services.js';
import { zoneInfo, intensityRows } from './js/zones.js';

const RUSH = 2.4;            // morning factor over free-flow car time, calibrated on 12 Google Maps routes
const GATE_RUSH_OK = 25;     // minutes to a toll entrance toward Senayan in the morning
const DEFAULT_DEST = [{ name: 'Senayan (GBK)', lat: -6.2186, lon: 106.8016 }];
const LEVELS = ['risk', 'check', 'ok', 'info'];
const LEVEL_TEXT = { risk: 'Risk', check: 'Check', ok: 'OK', info: 'Info', wait: 'Checking' };

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const worst = (...ls) => ls.filter(Boolean).sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b))[0] || 'info';
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

// ---------------------------------------------------------------- map

const map = L.map('map', { zoomControl: true, attributionControl: true }).setView([-6.26, 106.88], 11);
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' });

const ZoningLayer = L.Layer.extend({
  onAdd(m) { this._m = m; m.on('moveend', this._update, this); this._update(); },
  onRemove(m) { m.off('moveend', this._update, this); if (this._img) m.removeLayer(this._img); this._img = null; },
  _update() {
    const m = this._m;
    if (m.getZoom() < 13) { if (this._img) m.removeLayer(this._img); this._img = null; return; }
    const b = m.getBounds(), img = L.imageOverlay(svc.zoningImageUrl(b, m.getSize()), b, { opacity: 0.55, interactive: false });
    img.once('load', () => { if (this._img) m.removeLayer(this._img); this._img = img; });
    img.once('error', () => m.removeLayer(img));
    img.addTo(m);
  },
});
const zoningLayer = new ZoningLayer();
const found = L.layerGroup().addTo(map);
const pointLayer = L.layerGroup().addTo(map);
L.control.layers({ Map: osm, Satellite: sat }, { 'Zoning, DKI only (RDTR 2022)': zoningLayer, 'Places found': found },
  { collapsed: true }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);

map.on('click', (e) => {
  const { lat, lng } = e.latlng;
  L.popup().setLatLng(e.latlng).setContent('<button class="btn small" id="pop-check">Check this point</button>').openOn(map);
  setTimeout(() => {
    const b = $('#pop-check');
    if (b) b.onclick = () => { map.closePopup(); check({ lat, lon: lng, acc: 0, source: 'map' }); };
  });
});

function drawPoint(pt) {
  pointLayer.clearLayers();
  const approx = pt.acc > 30;
  if (approx) {
    L.circle([pt.lat, pt.lon], { radius: pt.acc, color: '#b45309', weight: 2, dashArray: '6 6', fillOpacity: 0.06 })
      .addTo(pointLayer);
  }
  const icon = L.divIcon({ className: '', html: `<div class="pin${approx ? ' approx' : ''}">${approx ? '~' : ''}</div>`,
    iconSize: [26, 26], iconAnchor: [13, 13] });
  const mk = L.marker([pt.lat, pt.lon], { icon, draggable: true, title: 'Drag onto the house to check again' }).addTo(pointLayer);
  mk.on('dragend', () => { const p = mk.getLatLng(); check({ lat: p.lat, lon: p.lng, acc: 0, source: 'map', label: st.pt.label }); });
  map.setView([pt.lat, pt.lon], Math.max(map.getZoom(), approx ? 15 : 16));
}

const COLORS = { river: '#2563eb', bank: '#2563eb', lake: '#0891b2', rail: '#7c3aed', power: '#dc2626', toll: '#ea580c' };
function drawFound() {
  found.clearLayers();
  if (!st.near) return;
  const mark = (p, cls, label) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="dot ${cls}"></div>`,
    iconSize: [14, 14], iconAnchor: [7, 7] }) }).bindTooltip(esc(label)).addTo(found);
  for (const [cat, item] of Object.entries(st.near.lines)) {
    if (item && item.d < 400) {
      L.polyline([[st.pt.lat, st.pt.lon], [item.lat, item.lon]], { color: COLORS[cat], weight: 2, dashArray: '3 5' })
        .bindTooltip(`${LINE_LABEL[cat]}: ${fmtDist(item.d)}`).addTo(found);
    }
  }
  st.near.rail.slice(0, 3).forEach((p) => mark(p, 'rail', `${p.info} ${p.name}`));
  st.near.brt.slice(0, 2).forEach((p) => mark(p, 'brt', `TransJakarta ${p.name}`));
  for (const k of ['market', 'hosp']) st.near[k].slice(0, 1).forEach((p) => mark(p, k, p.name));
  for (const lv of ['SD', 'SMP', 'SMA']) (st.near.sch[lv] || []).slice(0, 2).forEach((p) => mark(p, 'sch', p.name));
  if (st.gateBest) mark(st.gateBest, 'toll', `Toll gate ${st.gateBest.name}`);
  if (st.tollRoute) L.polyline(st.tollRoute.line, { color: '#ea580c', weight: 4, opacity: 0.7 }).addTo(found);
  if (st.dkiRt && st.dkiRt.match) {
    st.dkiRt.match.poly.forEach((poly) => L.polygon(poly.map((r) => pairs(r)), { color: '#1d4ed8', weight: 1, fillOpacity: 0.15 })
      .bindTooltip(`RT ${st.dkiRt.match.rt}/RW ${st.dkiRt.match.rw}: flood record`).addTo(found));
  }
}
const pairs = (flat) => { const o = []; for (let i = 0; i < flat.length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };

// ---------------------------------------------------------------- state

let st = {};
let run = 0;

function fresh(pt) {
  return { id: run, pt, addr: undefined, tiles: undefined, near: undefined, gates: undefined,
    road: { car: new Map(), foot: new Map(), carErr: null, footErr: null, done: false },
    zoning: undefined, hazard: {}, elev: undefined, dkiRt: undefined, access: undefined, named: undefined,
    tollRoute: undefined, gateBest: undefined };
}

function update(id, fn) {
  if (id !== run) return;
  fn();
  render();
}

async function check(pt) {
  const id = ++run;
  pt.lat = +(+pt.lat).toFixed(6); pt.lon = +(+pt.lon).toFixed(6);
  st = fresh(pt);
  $('#cands').innerHTML = '';
  setUrl(pt);
  drawPoint(pt);
  document.body.classList.add('has-report');
  render();

  const jobs = [
    jobStatic(id), jobAddress(id), jobZoning(id), jobHazard(id), jobAccess(id), jobDkiRt(id),
  ];
  const res = await Promise.allSettled(jobs);
  res.forEach((r) => { if (r.status === 'rejected') console.error('job failed:', r.reason); });
  if (id === run) saveHistory();
}

// ---------------------------------------------------------------- jobs

async function jobStatic(id) {
  const { lat, lon } = st.pt;
  const [tiles, gates] = await Promise.all([
    Promise.all(svc.tileKeysAround(lat, lon, 1).map(svc.loadTile)),
    svc.loadFile('gerbang.json').catch(() => []),
  ]);
  if (id !== run) return;
  const p = {}, l = {};
  for (const t of tiles) {
    for (const [k, v] of Object.entries(t.p || {})) (p[k] ||= []).push(...v);
    for (const [k, v] of Object.entries(t.l || {})) (l[k] ||= []).push(...v);
  }
  st.tiles = { p, l };
  st.gates = gates;
  st.near = computeNear();
  render();
  drawFound();
  const res = await Promise.allSettled([jobRoads(id), jobElevation(id)]);
  res.forEach((r) => { if (r.status === 'rejected') console.error('job failed:', r.reason); });
}

function computeNear() {
  const { lat, lon } = st.pt, P = projector(lat, lon);
  const pts = (cat, max = Infinity) => (st.tiles.p[cat] || [])
    .map((a) => ({ lat: a[0], lon: a[1], name: a[2], info: a[3], d: haversine(lat, lon, a[0], a[1]) }))
    .filter((x) => x.d <= max).sort((a, b) => a.d - b.d);
  const line = (cat, test) => {
    let best = null;
    for (const [name, info, flat] of st.tiles.l[cat] || []) {
      if (test && !test(info)) continue;
      const r = nearestOnFlat(flat, P);
      if (!best || r.d < best.d) best = { ...r, name, info };
    }
    return best;
  };
  const sch = {};
  for (const s of pts('sch', 6000)) {
    const [lv, raw, status, akr, students, rank] = s.info.split('|');
    (sch[lv] ||= []).push({ ...s, lv, raw, status, akr, students: +students || 0, rank });
  }
  for (const lv of Object.keys(sch)) {
    const within = sch[lv].filter((s) => s.d <= 3000);
    const nearestPublic = sch[lv].find((s) => s.status === 'N');
    const pick = (within.length ? within : sch[lv]).slice(0, 4);
    if (nearestPublic && !pick.includes(nearestPublic)) pick.push(nearestPublic);
    sch[lv] = pick;
  }
  const worship = pts('ibadah', 3000);
  const byReligion = {};
  for (const w of worship) if (!byReligion[w.info || 'other']) byReligion[w.info || 'other'] = w;

  const gates = (st.gates || []).map((g) => ({ lat: g[0], lon: g[1], name: g[2], ruas: g[3], toward: g[4] === 'S',
    kmOn: g[5], minOn: g[6], d: haversine(lat, lon, g[0], g[1]) })).sort((a, b) => a.d - b.d);

  return {
    rail: pts('rail', 15000).slice(0, 3),
    brt: pts('brt', 3000).slice(0, 2),
    bus: pts('bus', 1000).slice(0, 3),
    market: pts('market', 10000).slice(0, 2),
    super: pts('super', 10000).slice(0, 2),
    mall: pts('mall', 15000).slice(0, 2),
    hosp: pts('hosp', 15000).slice(0, 2),
    clinic: pts('clinic', 8000).slice(0, 2),
    mini: pts('mini', 2000),
    worship: byReligion,
    sch,
    gatesAny: gates.slice(0, 6),
    gatesToward: gates.filter((g) => g.toward).slice(0, 6),
    lines: {
      river: line('river'), bank: line('bank'), lake: line('lake'), rail: line('track'),
      power: line('power'), toll: line('toll'),
    },
  };
}

async function jobRoads(id) {
  const n = st.near, car = [], foot = [];
  const add = (list, key, p) => { if (p && !list.some((x) => x.key === key)) list.push({ key, lat: p.lat, lon: p.lon }); };
  n.gatesAny.forEach((g, i) => add(car, `gate:${g.name}:${g.lat}`, g));
  n.gatesToward.forEach((g) => add(car, `gate:${g.name}:${g.lat}`, g));
  const near = (p) => (p.d <= 1500 ? foot : car);   // past 1.5 km in a straight line, people ride
  n.rail.forEach((p, i) => add(near(p), `rail:${i}`, p));
  n.brt.forEach((p, i) => add(near(p), `brt:${i}`, p));
  n.bus.forEach((p, i) => add(foot, `bus:${i}`, p));
  ['market', 'super', 'mall', 'hosp', 'clinic'].forEach((k) => n[k].forEach((p, i) => add(car, `${k}:${i}`, p)));
  if (n.mini[0]) add(foot, 'mini:0', n.mini[0]);
  Object.entries(n.worship).forEach(([rel, p]) => add(foot, `worship:${rel}`, p));
  Object.entries(n.sch).forEach(([lv, list]) => list.forEach((p, i) => add(near(p), `sch:${lv}:${i}`, p)));
  destinations().forEach((d, i) => add(car, `dest:${i}`, d));

  const [rc, rf] = await Promise.allSettled([svc.table('car', st.pt, car), svc.table('foot', st.pt, foot)]);
  update(id, () => {
    if (rc.status === 'fulfilled') car.forEach((x, i) => st.road.car.set(x.key, rc.value[i])); else st.road.carErr = rc.reason.message;
    if (rf.status === 'fulfilled') foot.forEach((x, i) => st.road.foot.set(x.key, rf.value[i])); else st.road.footErr = rf.reason.message;
    st.road.done = true;
    const best = (list) => list.map((g) => ({ g, r: st.road.car.get(`gate:${g.name}:${g.lat}`) }))
      .filter((x) => x.r).sort((a, b) => a.r.s - b.r.s)[0];
    st.gateBestToward = best(n.gatesToward);
    st.gateBestAny = best(n.gatesAny);
    st.gateBest = (st.gateBestToward || st.gateBestAny || {}).g;
  });
  if (id === run && st.gateBest) {
    try {
      const r = await svc.route(st.pt, st.gateBest);
      update(id, () => { st.tollRoute = r; });
    } catch { /* the table already gave the numbers */ }
  }
  if (id === run) drawFound();
}

async function jobAddress(id) {
  try {
    const r = await svc.reverse(st.pt.lat, st.pt.lon);
    const a = r.address || {};
    update(id, () => {
      st.addr = {
        display: (r.display_name || '').replace(/, Indonesia$/, ''),
        road: a.road || a.pedestrian || a.footway || '',
        village: a.village || a.suburb || a.quarter || a.neighbourhood || '',
        district: a.city_district || a.district || a.municipality || '',
        city: a.city || a.county || a.regency || a.town || '',
        state: a.state || a.province || '',
        iso: a['ISO3166-2-lvl4'] || '',
      };
      st.named = matchNamed();
    });
  } catch (e) {
    update(id, () => { st.addr = { error: e.message }; st.named = matchNamed(); });
  }
}

async function jobZoning(id) {
  try {
    const z = await svc.dkiZoning(st.pt.lat, st.pt.lon);
    update(id, () => { st.zoning = z ? { attrs: z } : { none: true }; });
    if (z && (z.KODSZN || '').trim() === 'BJ') {
      // The pin is on a road: look at the plots on both sides.
      const around = [];
      for (const r of [15, 25]) for (let b = 0; b < 360; b += 45) { const [a, o] = offset(st.pt.lat, st.pt.lon, r, b); around.push({ lat: a, lon: o }); }
      const codes = await svc.dkiZoneCodes(around);
      update(id, () => { st.zoning.beside = codes.filter((c) => c && c.trim() !== 'BJ').map((c) => c.trim()); });
    }
  } catch (e) {
    update(id, () => { st.zoning = { error: e.message }; });
  }
}

async function jobHazard(id) {
  const { lat, lon } = st.pt;
  // The bundled copy answers at once; the live service replaces it when it answers.
  const copy = async (kind) => { try { return await svc.hazardFromCopy(kind, lat, lon); } catch { return undefined; } };
  const [cf, cl] = await Promise.all([copy('banjir'), copy('longsor')]);
  update(id, () => {
    st.hazard = { flood: cf && { v: cf.v, copy: cf.date }, slide: cl && { v: cl.v, copy: cl.date } };
  });
  const [f, l] = await Promise.allSettled([
    svc.inarisk('INDEKS_BAHAYA_BANJIR', lat, lon),
    svc.inarisk('INDEKS_BAHAYA_TANAHLONGSOR', lat, lon),
  ]);
  update(id, () => {
    if (f.status === 'fulfilled') st.hazard.flood = { v: f.value, live: true };
    else if (st.hazard.flood) st.hazard.flood.liveErr = f.reason.message;
    else st.hazard.flood = { error: f.reason.message };
    if (l.status === 'fulfilled') st.hazard.slide = { v: l.value, live: true };
    else if (!st.hazard.slide) st.hazard.slide = { error: l.reason.message };
    st.hazard.done = true;
  });
}

async function jobElevation(id) {
  const { lat, lon } = st.pt, pts = [{ lat, lon }];
  for (const r of [300, 800]) for (let b = 0; b < 360; b += 45) { const [a, o] = offset(lat, lon, r, b); pts.push({ lat: a, lon: o }); }
  const river = [st.near.lines.river, st.near.lines.bank].filter((x) => x && x.d < 1500).sort((a, b) => a.d - b.d)[0];
  if (river) pts.push({ lat: river.lat, lon: river.lon });
  try {
    const e = await svc.elevations(pts);
    const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    update(id, () => {
      st.elev = { here: e[0], ring300: mean(e.slice(1, 9)), ring800: mean(e.slice(9, 17)),
        river: river ? { e: e[17], d: river.d, name: river.name } : null };
    });
  } catch (err) {
    update(id, () => { st.elev = { error: err.message }; });
  }
}

const MINOR = ['footway', 'path', 'steps', 'pedestrian', 'cycleway', 'bridleway', 'corridor', 'track'];
const CARROAD = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link',
  'secondary_link', 'tertiary_link', 'residential', 'unclassified', 'living_street', 'service', 'road'];

async function jobAccess(id) {
  const P = projector(st.pt.lat, st.pt.lon);
  const [c, f, o] = await Promise.allSettled([
    svc.nearestRoad('car', st.pt), svc.nearestRoad('foot', st.pt), svc.roadsAround(st.pt.lat, st.pt.lon, 45),
  ]);
  update(id, () => {
    const ways = o.status === 'fulfilled' ? o.value.filter((w) => w.geometry && w.geometry.length > 1).map((w) => {
      const flat = []; w.geometry.forEach((g) => flat.push(g.lat, g.lon));
      return { tags: w.tags || {}, d: nearestOnFlat(flat, P).d };
    }).sort((a, b) => a.d - b.d) : null;
    st.access = {
      car: c.status === 'fulfilled' ? c.value : { error: c.reason.message },
      foot: f.status === 'fulfilled' ? f.value : { error: f.reason.message },
      ways, waysErr: o.status === 'rejected' ? o.reason.message : null,
    };
  });
}

async function jobDkiRt(id) {
  const { lat, lon } = st.pt;
  if (lat < -6.38 || lat > -6.08 || lon < 106.68 || lon > 106.98) { update(id, () => { st.dkiRt = { outside: true }; }); return; }
  try {
    const d = await svc.loadFile('banjir_rt.json');
    let match = null;
    for (const [kel, kec, rw, rt, k, h, kelas, polys] of d.rt) {
      if (polys.some((poly) => pointInPolygon(lat, lon, poly))) { match = { kel, kec, rw, rt, k, h, kelas, poly: polys.map((p) => p[0]) }; break; }
    }
    update(id, () => { st.dkiRt = { years: d.tahun, match }; });
  } catch (e) {
    update(id, () => { st.dkiRt = { error: e.message }; });
  }
}

let namedData;
function matchNamed() {
  if (!namedData) return [];
  const hay = [st.pt.query, st.pt.label, st.addr && st.addr.display].filter(Boolean).join(' | ').toLowerCase();
  if (!hay) return [];
  return namedData.perumahan.filter((r) => { try { return new RegExp(r.pola, 'i').test(hay); } catch { return false; } });
}
svc.loadFile('banjir_bernama.json').then((d) => { namedData = d; }).catch(() => {});

// ---------------------------------------------------------------- helpers for rendering

function inDki() {
  if (st.zoning && st.zoning.attrs) return true;
  const a = st.addr;
  if (a && !a.error) {
    if (a.iso) return a.iso === 'ID-JK';
    const tail = a.display.split(',').slice(-3).join(',');
    return /jakarta/i.test(`${a.state} ${tail}`) && !/bekasi|depok|tangerang|bogor/i.test(tail);
  }
  return undefined;
}

function roadCell(key, p, mode) {
  const r = st.road[mode].get(key);
  if (r) {
    const rush = mode === 'car' && r.s > 0 ? ` <span class="muted">(rush ~${fmtMin(r.s * RUSH)})</span>` : '';
    return `${fmtDist(r.m)} ${mode === 'foot' ? 'walk' : 'drive'}, ${fmtMin(r.s)}${rush}`;
  }
  return `<span class="muted">${fmtDist(p.d)} straight line</span>`;
}

function modeFor(key) { return st.road.foot.has(key) ? 'foot' : 'car'; }

function item(label, value, note = '') {
  return `<li><span class="k">${label}</span><span class="v">${value}${note ? `<span class="note">${note}</span>` : ''}</span></li>`;
}

function card(id, title, level, body, flags = []) {
  sections.push({ id, title, level, flags });
  const chip = `<span class="chip ${level}">${LEVEL_TEXT[level]}</span>`;
  return `<section class="card lvl-${level}" id="sec-${id}"><h2>${title}${chip}</h2>${body}</section>`;
}

let sections = [];

// ---------------------------------------------------------------- sections

function secZoning() {
  const z = st.zoning, links = `<p class="links">
    <a href="https://gistaru.atrbpn.go.id/rdtrinteraktif/" target="_blank" rel="noopener">GISTARU RDTR Interaktif</a>
    <a href="https://bhumi.atrbpn.go.id/peta" target="_blank" rel="noopener">BHUMI ATR/BPN</a>
    <button class="btn small" data-copy="${st.pt.lat}, ${st.pt.lon}">Copy coordinates</button></p>`;
  const shm = `<p class="note">A land title (SHM) does not change the zoning. A plot with SHM inside a green belt or a
    protection zone cannot get a building permit (PBG) for a house, and it is first in line when the government needs the land.</p>`;
  if (z === undefined) return card('zoning', 'Zoning (jalur hijau)', 'wait', '<p class="muted">Asking Jakarta Satu…</p>');
  if (z.attrs) {
    const zi = zoneInfo(z.attrs.KODSZN);
    let level = zi.level, flags = [];
    let head = `<p class="big"><b>${esc(zi.code)}</b> ${esc(z.attrs.NAMSZN || zi.id)}<br><span class="muted">${esc(zi.en)}</span></p>`;
    if (level === 'road') {
      const b = z.beside;
      if (b === undefined) {
        level = 'wait';
        head += '<p>The pin falls on a road. Looking at the plots on both sides…</p>';
      } else if (!b.length) {
        level = 'check';
        head += '<p>The pin falls on a road. Drag it onto the plot itself and the check runs again.</p>';
        flags.push(['check', 'Zoning: the pin is on a road, move it onto the plot']);
      } else {
        const count = {};
        b.forEach((c) => { count[c] = (count[c] || 0) + 1; });
        const list = Object.entries(count).sort((x, y) => y[1] - x[1]).map(([c]) => zoneInfo(c));
        level = worst(...list.map((x) => x.level === 'road' ? 'check' : x.level));
        head += `<p>The pin falls on a road. Plots 15 to 25 m from it are zoned:</p><ul class="flags">${list.map((x) =>
          `<li><b>${esc(x.code)}</b> ${esc(x.id)} <span class="muted">(${esc(x.en)})</span></li>`).join('')}</ul>
          <p class="muted">Drag the pin onto the house to read its own plot.</p>`;
        const bad = list.filter((x) => x.level === 'risk');
        if (bad.length) flags.push(['risk', `Zoning beside this road includes ${bad.map((x) => `${x.code} ${x.en}`).join(', ')}`]);
        else if (level === 'check') flags.push(['check', `Zoning beside this road: ${list.map((x) => x.code).join(', ')}`]);
      }
    } else if (level === 'risk') {
      flags.push(['risk', `Zoning ${zi.code}: ${zi.en}, not a housing zone`]);
    } else if (level === 'check') {
      flags.push(['check', `Zoning ${zi.code}: ${zi.en}. Houses may be allowed with conditions (ITBX table)`]);
    }
    const rows = intensityRows(z.attrs);
    const intensity = rows.length ? `<details><summary>Building rules for this block</summary><ul class="rules">${rows.map((r) =>
      `<li><b>${r.label}</b><br>${r.parts.map(esc).join('<br>')}</li>`).join('')}</ul></details>` : '';
    const where = z.attrs.WADMKD ? `<p class="muted">Block in Kelurahan ${esc(z.attrs.WADMKD)}, Kecamatan ${esc(z.attrs.WADMKC || '')}</p>` : '';
    return card('zoning', 'Zoning (jalur hijau)', level, `${head}${where}
      <p class="muted">Source: RDTR DKI Jakarta 2022 (Pergub 31/2022) on Jakarta Satu. Zone edges follow the plan map, so a pin
      near an edge can fall on the neighbouring zone. Turn on the zoning layer on the map to see the edges.</p>
      <p><button class="btn small" id="show-zoning">Show zoning on the map</button></p>${intensity}${shm}`, flags);
  }
  const dki = inDki();
  if (z.error && dki !== false) {
    return card('zoning', 'Zoning (jalur hijau)', 'check', `<p>The DKI zoning service on Jakarta Satu is not answering right now
      <span class="muted">(${esc(z.error)})</span>. It goes down from time to time; try again later, or read the zone in GISTARU.</p>
      <p><button class="btn small" data-retry="zoning">Try again</button></p>${links}${shm}`, [['check', 'Zoning not checked (service did not answer)']]);
  }
  return card('zoning', 'Zoning (jalur hijau)', 'check', `<p>Outside DKI Jakarta, so zoning is not checked automatically.
    Bekasi, Depok, Bogor and Tangerang publish their RDTR through ATR/BPN. Open one of these, paste the coordinates in the search box,
    and look for the sub-zone code at the pin: R means housing, RTH or PS means green space or a setback zone.</p>${links}${shm}`,
  [['check', 'Zoning outside DKI: check GISTARU or BHUMI by hand']]);
}

function hazardText(v, kind) {
  if (v === null) return ['ok', `Outside the mapped ${kind} hazard area`];
  const cls = v >= 0.666 ? ['risk', 'high'] : v >= 0.333 ? ['check', 'medium'] : ['ok', 'low'];
  return [cls[0], `${cls[1]} (index ${v.toFixed(2)})`];
}

function secFlood() {
  const out = [], flags = [];
  let level = 'ok';
  const h = st.hazard;
  if (!h.flood) out.push(item('BNPB flood hazard', '<span class="muted">asking InaRISK…</span>'));
  else if (h.flood.error) {
    level = worst(level, 'check');
    flags.push(['check', 'Flood hazard not checked: InaRISK did not answer']);
    out.push(item('BNPB flood hazard', `<span class="muted">Not checked: ${esc(h.flood.error)}.</span>
      <a href="https://inarisk.bnpb.go.id/" target="_blank" rel="noopener">Open InaRISK</a>`));
  }
  else {
    const [lv, t] = hazardText(h.flood.v, 'flood');
    level = worst(level, lv);
    if (lv !== 'ok') flags.push([lv, `BNPB flood hazard ${t}`]);
    const src = h.flood.live ? '' : h.done ? ` From the copy saved on ${h.flood.copy}; the live service did not answer.` :
      ` From the copy saved on ${h.flood.copy}; asking the live service…`;
    out.push(item('BNPB flood hazard', t, `InaRISK national model, 100 m grid. It says how exposed the area is, not whether this house floods.${src}`));
  }
  if (h.slide && !h.slide.error && h.slide.v !== null) {
    const [lv, t] = hazardText(h.slide.v, 'landslide');
    level = worst(level, lv);
    if (lv !== 'ok') flags.push([lv, `BNPB landslide hazard ${t}`]);
    out.push(item('BNPB landslide hazard', t));
  }

  const r = st.dkiRt;
  if (r && !r.outside && !r.error && (inDki() !== false)) {
    if (r.match) {
      const m = r.match, years = r.years.filter((y, i) => m.k[i] > 0);
      const events = m.k.reduce((a, b) => a + b, 0), days = m.h.reduce((a, b) => a + b, 0);
      const lv = events >= 2 || days >= 2 ? 'risk' : 'check';
      level = worst(level, lv);
      flags.push([lv, `BPBD DKI: RT ${m.rt}/RW ${m.rw} ${m.kel} flooded in ${years.join(', ')}`]);
      out.push(item('BPBD DKI record for this RT', `RT ${esc(m.rt)}/RW ${esc(m.rw)}, ${esc(m.kel)}: flooded in ${years.join(', ')}
        (${events} event${events === 1 ? '' : 's'}, ${days} day${days === 1 ? '' : 's'} in 2021 to 2024)`,
      'The RT boundary is outlined on the map.'));
    } else if (inDki()) {
      out.push(item('BPBD DKI record for this RT', 'No flood recorded for this RT in 2021 to 2024'));
    }
  } else if (r && r.error) {
    out.push(item('BPBD DKI record', `<span class="muted">${esc(r.error)}</span>`));
  }

  const e = st.elev;
  if (e === undefined) out.push(item('Ground height', '<span class="muted">asking Open-Meteo…</span>'));
  else if (e.error) out.push(item('Ground height', `<span class="muted">${esc(e.error)}</span>`));
  else {
    const d800 = e.here - e.ring800, d300 = e.here - e.ring300;
    let t = `${Math.round(e.here)} m above sea level. `;
    t += `${Math.abs(d800) < 0.5 ? 'About level with' : d800 < 0 ? `${Math.abs(d800).toFixed(1)} m lower than` : `${d800.toFixed(1)} m higher than`} the ground 800 m around it`;
    let lv = 'ok';
    if (d800 <= -2 || d300 <= -1.5) { lv = 'check'; flags.push(['check', `Low spot: ${Math.abs(d800).toFixed(1)} m below the surrounding area`]); }
    if (e.river) {
      const dh = e.here - e.river.e;
      t += `. ${dh.toFixed(1)} m above the nearest river point ${e.river.name ? `(${esc(e.river.name)}) ` : ''}${fmtDist(e.river.d)} away`;
      if ((e.river.d < 150 && dh < 3) || (e.river.d < 400 && dh < 1.5)) {
        lv = 'check'; flags.push(['check', `Only ${dh.toFixed(1)} m above a river ${fmtDist(e.river.d)} away`]);
      }
    }
    level = worst(level, lv);
    out.push(item('Ground height', t, 'Copernicus 90 m surface model. Use it to compare with the surroundings, not as an exact height.'));
  }

  const named = st.named || [];
  if (named.length) {
    level = worst(level, 'risk');
    for (const n of named) {
      flags.push(['risk', `${n.nama} was reported flooded (${n.kejadian})`]);
      const src = n.sumber.map((k) => namedData.sumber[k]).filter(Boolean)
        .map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.tanggal)}</a>`).join(', ');
      out.push(item('In the news', `${esc(n.nama)} (${esc(n.kecamatan)}, ${esc(n.kota)}): flooded ${esc(n.kejadian)}${n.tinggi_cm ? `, up to ${esc(n.tinggi_cm)} cm` : ''}`, `Source: ${src}`));
    }
  }
  if (!h.flood || e === undefined) level = level === 'ok' ? 'wait' : level;
  out.push('<li class="hint">Ask the neighbours and the RT head about the last flood, and look for water lines on walls and raised floors.</li>');
  return card('flood', 'Flood and terrain', level, `<ul class="rows">${out.join('')}</ul>`, flags);
}

const LINE_LABEL = { river: 'River or canal', bank: 'River bank', lake: 'Lake or situ', rail: 'Railway', power: 'High voltage line', toll: 'Toll road' };

function secSetback() {
  const ln = st.near && st.near.lines;
  if (!ln) return card('setback', 'Setbacks (sempadan)', 'wait', '<p class="muted">Loading map data…</p>');
  const out = [], flags = [];
  let level = 'ok';
  const add = (lv, label, text, note, flag) => { level = worst(level, lv); out.push(item(label, text, note)); if (flag && lv !== 'ok' && lv !== 'info') flags.push([lv, flag]); };

  const river = [ln.river, ln.bank].filter(Boolean).sort((a, b) => a.d - b.d)[0];
  if (river && river.d < 300) {
    const nm = river.name ? esc(river.name) : 'unnamed';
    const viaBank = river === ln.bank;
    const d = river.d;
    const lv = d < 15 ? 'risk' : d < 50 ? 'check' : 'info';
    add(lv, LINE_LABEL.river, `${fmtDist(d)} from ${nm} ${viaBank ? '(bank edge)' : '(centre line)'}`,
      d < 50 ? 'In cities the setback is 10 to 30 m from the bank of a river without a levee, or 3 m from the outer toe of a levee (Permen PUPR 28/2015). Rivers being widened (normalisasi) can take more.' : '',
      `${fmtDist(d)} from river ${nm}${d < 15 ? ': likely inside the river setback' : ''}`);
  } else add('ok', LINE_LABEL.river, river ? `${fmtDist(river.d)} away` : 'none within 3 km');

  const lake = ln.lake;
  if (lake && lake.d < 300) {
    const lv = lake.d < 50 ? 'risk' : lake.d < 100 ? 'check' : 'info';
    add(lv, LINE_LABEL.lake, `${fmtDist(lake.d)} from ${lake.name ? esc(lake.name) : 'a lake'} (${esc(lake.info)} ha)`,
      'Lake and situ setback is at least 50 m from the highest water line (Permen PUPR 28/2015).', `${fmtDist(lake.d)} from ${lake.name || 'a lake or situ'}`);
  }

  const rail = ln.rail;
  if (rail && rail.d < 200) {
    const lv = rail.d < 10 ? 'risk' : rail.d < 20 ? 'check' : 'info';
    add(lv, LINE_LABEL.rail, `${fmtDist(rail.d)} from the track${rail.info === 'highspeed' ? ' (high-speed line)' : ''}`,
      'Railway land is at least 6 m beyond the track area, plus a 9 m supervision strip (UU 23/2007). Expect train noise within about 100 m.',
      `${fmtDist(rail.d)} from a railway${rail.d < 10 ? ': likely on railway land' : ''}`);
  } else add('ok', LINE_LABEL.rail, rail ? `${fmtDist(rail.d)} away` : 'none within 3 km');

  const pw = ln.power;
  if (pw && pw.d < 200) {
    const kv = +pw.info || 0, big = kv >= 275;
    const lv = pw.d < (big ? 30 : 20) ? 'risk' : pw.d < (big ? 60 : 50) ? 'check' : 'info';
    add(lv, LINE_LABEL.power, `${fmtDist(pw.d)} from a ${kv ? `${kv} kV ` : ''}line${big ? ' (SUTET)' : kv >= 66 ? ' (SUTT)' : ''}`,
      'Permen ESDM 13/2021 sets clearance space under and beside SUTT and SUTET lines. Houses right beside them are hard to resell and some buyers avoid them.',
      `${fmtDist(pw.d)} from a ${kv ? `${kv} kV ` : ''}power line`);
  } else add('ok', LINE_LABEL.power, pw ? `${fmtDist(pw.d)} away` : 'none within 3 km');

  const tol = ln.toll;
  if (tol && tol.d < 150) {
    add(tol.d < 40 ? 'check' : 'info', LINE_LABEL.toll, `${fmtDist(tol.d)} from ${esc(tol.name || 'a toll road')}`,
      'Noise and dust. Toll roads also get widened; ask about planned works.', `${fmtDist(tol.d)} from a toll road (noise)`);
  }
  out.push('<li class="hint">Distances come from OpenStreetMap lines, usually accurate to 5 to 10 m. The legal setback line is set by the local government, so ask at the kelurahan or check the plan map.</li>');
  return card('setback', 'Setbacks (sempadan)', level, `<ul class="rows">${out.join('')}</ul>`, flags);
}

function secAccess() {
  const a = st.access;
  const sv = `<a href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${st.pt.lat},${st.pt.lon}" target="_blank" rel="noopener">Street View here</a>`;
  if (!a) return card('access', 'Road access', 'wait', '<p class="muted">Checking the roads next to the point…</p>');
  const out = [], flags = [];
  let level = 'check', verdict = '';
  const w = a.ways && a.ways[0];
  const width = w && parseFloat(String(w.tags.width || w.tags['width:carriageway'] || '').replace(',', '.'));
  const carM = a.car && !a.car.error ? a.car.m : null, footM = a.foot && !a.foot.error ? a.foot.m : null;
  if (w && w.d <= 25 && MINOR.includes(w.tags.highway)) {
    level = 'risk'; verdict = 'Footpath or alley: likely motorbike or walking only';
  } else if (w && w.d <= 25 && (w.tags.motorcar === 'no' || w.tags.motor_vehicle === 'no')) {
    level = 'risk'; verdict = 'Mapped as closed to cars';
  } else if (w && w.d <= 25 && width) {
    if (width < 2.5) { level = 'risk'; verdict = `Mapped width ${width} m: motorbike only`; }
    else if (width < 4.5) { level = 'check'; verdict = `Mapped width ${width} m: one car at a time`; }
    else { level = 'ok'; verdict = `Mapped width ${width} m: two cars can pass`; }
  } else if (carM != null && carM <= 20) {
    const hw = w ? w.tags.highway : '';
    level = ['service', 'living_street', 'unclassified', 'track', ''].includes(hw) ? 'check' : 'ok';
    verdict = level === 'ok' ? 'A car road reaches the point' : 'A car road reaches the point, but small streets are often narrow';
  } else if (carM != null && carM <= 60) {
    level = 'check';
    verdict = `The nearest car road is ${fmtDist(carM)} away${footM != null && footM + 10 < carM ? '; the last stretch is only mapped as a path' : ''}`;
  } else if (carM != null) {
    level = 'risk'; verdict = `No car road within ${fmtDist(carM)}: likely motorbike or walking access`;
  } else {
    verdict = 'The routing service did not answer';
  }
  if (level !== 'ok') flags.push([level, `Access: ${verdict}`]);
  out.push(`<li class="verdict">${esc(verdict)}</li>`);
  if (w) {
    const t = w.tags, bits = [t.highway, t.surface && `surface ${t.surface}`, t.lanes && `${t.lanes} lanes`, t.oneway === 'yes' && 'one-way'].filter(Boolean);
    out.push(item('Nearest street', `${esc(t.name || 'unnamed')} <span class="muted">(${esc(bits.join(', '))}, ${fmtDist(w.d)})</span>`));
  } else if (a.waysErr) {
    out.push(item('Nearest street', `<span class="muted">OpenStreetMap details unavailable (${esc(a.waysErr)})</span>`));
  }
  if (carM != null) out.push(item('Car road', `${fmtDist(carM)} away${a.car.name ? `, ${esc(a.car.name)}` : ''}`));
  if (footM != null) out.push(item('Walking path', `${fmtDist(footM)} away${a.foot.name ? `, ${esc(a.foot.name)}` : ''}`));
  out.push(`<li class="hint">OpenStreetMap rarely records how wide a gang is. Look at ${sv} or visit; a carport also needs a gate wide enough to turn in.</li>`);
  return card('access', 'Road access', level, `<ul class="rows">${out.join('')}</ul>`, flags);
}

function gateRow(x, label) {
  if (!x) return '';
  const { g, r } = x;
  const on = g.toward && g.kmOn ? `<span class="note">Then about ${g.kmOn} km and ${g.minOn} min on toll roads to Senayan, free flow.</span>` : '';
  return `<li><span class="k">${label}</span><span class="v"><b>${esc(g.name)}</b> <span class="muted">${esc(g.ruas)}</span><br>
    ${fmtDist(r.m)} drive, ${fmtMin(r.s)} free flow, about ${fmtMin(r.s * RUSH)} on a weekday morning${on}</span></li>`;
}

function secToll() {
  const n = st.near;
  if (!n) return card('toll', 'Toll access', 'wait', '<p class="muted">Loading toll gates…</p>');
  if (!st.road.done) {
    const g = n.gatesToward[0] || n.gatesAny[0];
    return card('toll', 'Toll access', 'wait', `<p class="muted">Routing… nearest gate in a straight line: ${esc(g ? g.name : '-')} ${g ? fmtDist(g.d) : ''}</p>`);
  }
  if (!st.gateBestAny && !st.gateBestToward) {
    return card('toll', 'Toll access', 'info', `<p class="muted">The routing service did not answer (${esc(st.road.carErr || 'no route')}).</p>
      <p><button class="btn small" data-retry="roads">Try again</button></p>`);
  }
  const flags = [];
  let level = 'info';
  if (st.gateBestToward) {
    const rush = st.gateBestToward.r.s * RUSH / 60;
    level = rush <= GATE_RUSH_OK ? 'ok' : 'check';
    if (level === 'check') flags.push(['check', `Toll gate toward Senayan is about ${Math.round(rush)} min away in the morning`]);
  }
  const same = st.gateBestAny && st.gateBestToward && st.gateBestAny.g === st.gateBestToward.g;
  const body = `<ul class="rows">${gateRow(st.gateBestToward, 'Entrance toward Senayan')}
    ${same ? '' : gateRow(st.gateBestAny, 'Nearest entrance, any direction')}</ul>
    <p class="hint">Morning times multiply the free-flow time by ${RUSH}, a factor measured on 12 Google Maps routes in East Jakarta and
    Bekasi at 06:30. Gates were tested one by one: entrances that lead away from Senayan or need you to exit and re-enter are marked separately.</p>`;
  return card('toll', 'Toll access', level, body, flags);
}

function poiRows(list, prefix, label, fmt) {
  return list.map((p, i) => item(i === 0 ? label : '', `${fmt ? fmt(p) : esc(p.name)}<br>${roadCell(`${prefix}:${i}`, p, modeFor(`${prefix}:${i}`))}`)).join('');
}

function secTransit() {
  const n = st.near;
  if (!n) return card('transit', 'Public transport', 'wait', '<p class="muted">Loading stations…</p>');
  let level = 'info';
  const flags = [];
  const r0 = n.rail[0], f0 = r0 && st.road.foot.get('rail:0');
  if (r0 && (f0 ? f0.m <= 1500 : r0.d <= 1100)) level = 'ok';
  const b0 = n.brt[0] && (st.road.foot.get('brt:0') || { m: n.brt[0].d });
  if (b0 && b0.m <= 800) level = 'ok';
  if (!r0 || r0.d > 5000) flags.push(['info', 'No train station within 5 km']);
  const rows = [
    poiRows(n.rail, 'rail', 'Train station', (p) => `<b>${esc(p.name)}</b> <span class="tag">${esc(p.info)}</span>`),
    poiRows(n.brt, 'brt', 'TransJakarta BRT', (p) => `<b>${esc(p.name)}</b>`),
    poiRows(n.bus, 'bus', 'Bus stop', (p) => `${esc(p.name || 'unnamed stop')}${p.info ? ` <span class="tag">${esc(p.info)}</span>` : ''}`),
  ].join('');
  return card('transit', 'Public transport', level, `<ul class="rows">${rows || item('Nearby', 'nothing found in OpenStreetMap')}</ul>
    <p class="hint">Stops come from OpenStreetMap. Angkot and feeder routes are mostly not mapped.</p>`, flags);
}

const RELIGION = { muslim: 'Mosque or musala', christian: 'Church', buddhist: 'Vihara', hindu: 'Pura', other: 'Place of worship' };

function secNeeds() {
  const n = st.near;
  if (!n) return card('needs', 'Daily needs', 'wait', '<p class="muted">Loading places…</p>');
  const mini500 = n.mini.filter((p) => p.d <= 500).length;
  const rows = [
    poiRows(n.market, 'market', 'Traditional market'),
    poiRows(n.super, 'super', 'Supermarket'),
    item('Minimarkets', `${mini500} within 500 m${n.mini[0] ? `; nearest ${esc(n.mini[0].name)}, ${roadCell('mini:0', n.mini[0], 'foot')}` : ''}`),
    poiRows(n.mall.slice(0, 1), 'mall', 'Mall'),
    poiRows(n.hosp, 'hosp', 'Hospital'),
    poiRows(n.clinic.slice(0, 1), 'clinic', 'Clinic or puskesmas'),
    ...Object.entries(n.worship).filter(([rel]) => RELIGION[rel]).map(([rel, p]) =>
      item(RELIGION[rel], `${esc(p.name || 'unnamed')}<br>${roadCell(`worship:${rel}`, p, 'foot')}`)),
  ].join('');
  return card('needs', 'Daily needs', 'info', `<ul class="rows">${rows}</ul>
    <p class="hint">From OpenStreetMap. Small warungs, pasar kaget and many clinics are missing.</p>`);
}

const LV_LABEL = { TK: 'Kindergarten (TK, RA)', SD: 'Primary (SD, MI)', SMP: 'Junior high (SMP, MTs)', SMA: 'Senior high (SMA, MA)', SMK: 'Vocational (SMK)' };

function secSchools() {
  const n = st.near;
  if (!n) return card('schools', 'Schools', 'wait', '<p class="muted">Loading schools…</p>');
  const blocks = [];
  for (const lv of ['TK', 'SD', 'SMP', 'SMA', 'SMK']) {
    const list = n.sch[lv] || [];
    if (!list.length) continue;
    blocks.push(`<h3>${LV_LABEL[lv]}</h3><ul class="rows">${list.map((s, i) => {
      const key = `sch:${lv}:${i}`;
      const tags = [s.status === 'N' ? '<span class="tag pub">public</span>' : '<span class="tag">private</span>',
        s.akr ? `<span class="tag">accr. ${s.akr}</span>` : '', s.students ? `<span class="muted">${s.students} students</span>` : '',
        s.rank ? `<span class="tag rank">${esc(s.rank)}</span>` : ''].filter(Boolean).join(' ');
      const r = st.road[modeFor(key)].get(key);
      const road = r ? ` · ${fmtDist(r.m)} ${modeFor(key) === 'foot' ? 'walk' : 'drive'}, ${fmtMin(r.s)}` : '';
      return `<li><span class="v"><b>${esc(s.name)}</b> ${tags}<br>${fmtDist(s.d)} straight line${road}</span></li>`;
    }).join('')}</ul>`);
  }
  return card('schools', 'Schools', 'info', `${blocks.join('') || '<p>No school found within 6 km.</p>'}
    <p class="hint">School list from Kemendikdasmen and Kemenag (datawan-labs/schools). Admission by distance (zonasi or domisili)
    in West Java ranks applicants by straight-line distance; DKI uses the RT and kelurahan of the family card. Check the current
    year's SPMB rules.</p>`);
}

function destinations() { return load('hlc.dest', DEFAULT_DEST); }

function secCommute() {
  const list = destinations();
  const rows = list.map((d, i) => {
    const r = st.road.car.get(`dest:${i}`);
    const val = r ? `${fmtDist(r.m)}, ${fmtMin(r.s)} free flow, about ${fmtMin(r.s * RUSH)} at 06:30` :
      st.road.done ? '<span class="muted">no route</span>' : '<span class="muted">routing…</span>';
    return `<li><span class="k">${esc(d.name)} <button class="x" data-del-dest="${i}" title="Remove">×</button></span><span class="v">${val}<br>
      <a href="${gmaps(st.pt, d, 0)}" target="_blank" rel="noopener">Google Maps, car, Monday 06:30</a> ·
      <a href="${gmaps(st.pt, d, 3)}" target="_blank" rel="noopener">transit</a></span></li>`;
  }).join('');
  return card('commute', 'Commute', 'info', `<ul class="rows">${rows || '<li class="muted">No destinations yet.</li>'}</ul>
    <form id="dest-form" class="inline"><input name="name" placeholder="Name, e.g. Office" required>
    <input name="where" placeholder="Coordinates or Google Maps link" required><button class="btn small">Add</button></form>
    <p class="hint">Destinations stay in this browser only. Google Maps links open with a Monday 06:30 departure, which gives real traffic estimates.</p>`);
}

function nextMonday0630() {
  const jkt = new Date(Date.now() + 7 * 3600e3);
  let d = Date.UTC(jkt.getUTCFullYear(), jkt.getUTCMonth(), jkt.getUTCDate(), 6, 30);
  do { d += 86400e3; } while (new Date(d).getUTCDay() !== 1);
  return Math.round(d / 1000); // Google reads this wall-clock time as UTC
}

function gmaps(a, b, mode) {
  return `https://www.google.com/maps/dir/${a.lat},${a.lon}/${b.lat},${b.lon}/data=!4m6!4m5!2m3!6e0!7e2!8j${nextMonday0630()}!3e${mode}`;
}

function secLocation() {
  const pt = st.pt, a = st.addr;
  const acc = pt.source === 'gps' ? `GPS, about ±${Math.round(pt.acc)} m` : pt.acc > 30 ?
    `Approximate, ±${fmtDist(pt.acc)}. Drag the pin onto the house for a sharper check.` : pt.approx ? 'From a map view centre, may be off' : 'Exact point';
  const addr = a === undefined ? '<span class="muted">finding the address…</span>' : a.error ? '' : esc(a.display);
  const title = esc(pt.label || (a && !a.error && (a.road || a.village)) || `${pt.lat}, ${pt.lon}`);
  const outside = pt.lat < svc.BOX.s || pt.lat > svc.BOX.n || pt.lon < svc.BOX.w || pt.lon > svc.BOX.e;
  return `${outside ? '<p class="warn">This point is outside Jabodetabek. The bundled data (stations, schools, toll gates, rivers) covers Jabodetabek only, so only the live checks mean anything here.</p>' : ''}<div class="loc"><div class="loc-title">${title}</div><div class="loc-sub">${addr}</div>
    <div class="loc-sub"><span class="${pt.acc > 30 ? 'approx-text' : ''}">${esc(acc)}</span> · ${pt.lat}, ${pt.lon}</div>
    <div class="actions">
      <button class="btn small" id="copy-summary">Copy summary</button>
      <button class="btn small" id="copy-link">Copy link</button>
      <a class="btn small" href="https://www.google.com/maps/search/?api=1&query=${pt.lat},${pt.lon}" target="_blank" rel="noopener">Google Maps</a>
      <a class="btn small" href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${pt.lat},${pt.lon}" target="_blank" rel="noopener">Street View</a>
    </div></div>`;
}

function secSummary() {
  const risks = [], checks = [], waiting = [];
  for (const s of sections) {
    if (s.level === 'wait') waiting.push(s.title);
    for (const [lv, text] of s.flags) (lv === 'risk' ? risks : lv === 'check' ? checks : []).push({ text, id: s.id });
  }
  const li = (x) => `<li><a href="#sec-${x.id}">${esc(x.text)}</a></li>`;
  const level = risks.length ? 'risk' : checks.length ? 'check' : waiting.length ? 'wait' : 'ok';
  const body = `${risks.length ? `<h3 class="risk-text">Risks</h3><ul class="flags">${risks.map(li).join('')}</ul>` : ''}
    ${checks.length ? `<h3 class="check-text">Check on site</h3><ul class="flags">${checks.map(li).join('')}</ul>` : ''}
    ${!risks.length && !checks.length && !waiting.length ? '<p>Nothing flagged. Still visit at rush hour and after heavy rain.</p>' : ''}
    ${waiting.length ? `<p class="muted">Still checking: ${waiting.map(esc).join(', ')}</p>` : ''}`;
  return `<section class="card summary lvl-${level}" id="sec-summary"><h2>At a glance<span class="chip ${level}">${LEVEL_TEXT[level]}</span></h2>${body}</section>`;
}

let renderLater = false;
function render() {
  if (!st.pt) return;
  const act = document.activeElement;
  if (act && act.closest && act.closest('#report form')) { renderLater = true; return; }
  renderLater = false;
  sections = [];
  const parts = [secZoning(), secFlood(), secSetback(), secAccess(), secToll(), secTransit(), secNeeds(), secSchools(), secCommute()];
  $('#report').innerHTML = secLocation() + secSummary() + parts.join('') + SOURCES;
  st.flags = sections;
}

const SOURCES = `<section class="card" id="sec-sources"><h2>Sources and limits</h2><ul class="src">
  <li>OpenStreetMap contributors (ODbL): stations, stops, markets, shops, clinics, rivers, lakes, railways, power lines, toll roads and gates.</li>
  <li>Toll gates: every gate in OpenStreetMap was routed one by one to sort entrances toward Senayan from exits and entrances going the other way.</li>
  <li>Routing: OSRM public servers (project-osrm.org for cars, routing.openstreetmap.de for walking). Free-flow times, no live traffic.</li>
  <li>Address search: Nominatim and Photon on OpenStreetMap data.</li>
  <li>Flood and landslide hazard: BNPB InaRISK. Flood record per RT 2021 to 2024: BPBD DKI Jakarta via Jakarta Satu.</li>
  <li>Zoning: RDTR DKI Jakarta 2022 on Jakarta Satu. Outside Jakarta, open GISTARU or BHUMI from ATR/BPN.</li>
  <li>Ground height: Open-Meteo elevation API (Copernicus DEM, 90 m).</li>
  <li>Schools: Kemendikdasmen and Kemenag data compiled by datawan-labs/schools.</li>
  <li>Flooded estates in the news: a hand-made list with links to each article.</li>
  </ul><p class="hint">This page helps decide which houses are worth a visit. It is not a legal or technical survey. Before paying a deposit,
  check the certificate and zoning (KRK or PKKPR) at the land office or the local government.</p></section>`;

// ---------------------------------------------------------------- summary text, link, history

function summaryText() {
  const pt = st.pt, lines = [`House location check: ${pt.label || (st.addr && st.addr.display) || ''}`.trim(),
    `${pt.lat}, ${pt.lon}${pt.acc > 30 ? ` (approximate, ±${fmtDist(pt.acc)})` : ''}`, location.href, ''];
  for (const lv of ['risk', 'check']) {
    const fl = sections.flatMap((s) => s.flags.filter((f) => f[0] === lv).map((f) => f[1]));
    if (fl.length) lines.push(lv === 'risk' ? 'Risks:' : 'Check on site:', ...fl.map((f) => `- ${f}`), '');
  }
  if (st.zoning && st.zoning.attrs) { const z = zoneInfo(st.zoning.attrs.KODSZN); lines.push(`Zoning: ${z.code} ${z.id}`); }
  if (st.gateBestToward) { const { g, r } = st.gateBestToward; lines.push(`Toll toward Senayan: ${g.name}, ${fmtDist(r.m)}, ~${fmtMin(r.s * RUSH)} morning`); }
  const r0 = st.near && st.near.rail[0];
  if (r0) { const r = st.road.foot.get('rail:0') || st.road.car.get('rail:0'); lines.push(`Station: ${r0.info} ${r0.name}, ${fmtDist(r ? r.m : r0.d)}`); }
  for (const lv of ['SD', 'SMP']) {
    const s = st.near && (st.near.sch[lv] || []).find((x) => x.status === 'N');
    if (s) lines.push(`Nearest public ${lv}: ${s.name}, ${fmtDist(s.d)} straight line`);
  }
  return lines.join('\n');
}

function setUrl(pt) {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('lat', pt.lat);
  u.searchParams.set('lon', pt.lon);
  if (pt.acc > 30) u.searchParams.set('acc', Math.round(pt.acc));
  if (pt.label) u.searchParams.set('label', pt.label);
  history.replaceState(null, '', u);
}

function saveHistory() {
  const h = load('hlc.history', []).filter((x) => !(Math.abs(x.lat - st.pt.lat) < 1e-5 && Math.abs(x.lon - st.pt.lon) < 1e-5));
  const risk = sections.reduce((n, s) => n + s.flags.filter((f) => f[0] === 'risk').length, 0);
  const chk = sections.reduce((n, s) => n + s.flags.filter((f) => f[0] === 'check').length, 0);
  h.unshift({ label: st.pt.label || (st.addr && !st.addr.error && (st.addr.road || st.addr.village)) || `${st.pt.lat}, ${st.pt.lon}`,
    lat: st.pt.lat, lon: st.pt.lon, acc: st.pt.acc || 0, risk, chk, t: Date.now() });
  save('hlc.history', h.slice(0, 15));
  renderHistory();
}

function renderHistory() {
  const h = load('hlc.history', []);
  $('#history').innerHTML = h.length ? `<details><summary>Recent checks (${h.length})</summary><ul>${h.map((x, i) =>
    `<li><a href="#" data-hist="${i}">${esc(x.label)}</a> <span class="muted">${x.risk ? `${x.risk} risk` : ''}${x.risk && x.chk ? ', ' : ''}${x.chk ? `${x.chk} to check` : ''}</span></li>`).join('')}
    </ul><button class="btn small ghost" id="clear-history">Clear</button></details>` : '';
}

// ---------------------------------------------------------------- input

async function submit(text) {
  const p = parseInput(text);
  const cands = $('#cands');
  if (p.kind === 'empty') return;
  if (p.kind === 'shortlink') {
    cands.innerHTML = `<p class="warn">Short links (maps.app.goo.gl) can't be opened from this page. Open the link, press and hold the pin
      (or right-click it on a computer), copy the coordinates shown, and paste them here.</p>`;
    return;
  }
  if (p.kind === 'url-without-coordinate') {
    cands.innerHTML = '<p class="warn">This link has no coordinates in it. Open it, then copy the coordinates of the pin.</p>';
    return;
  }
  if (p.kind === 'coord') return check({ lat: p.lat, lon: p.lon, acc: p.approx ? 150 : 0, approx: p.approx, source: 'coord', query: text });
  cands.innerHTML = '<p class="muted">Searching…</p>';
  try {
    const rows = await svc.geocode(p.q);
    if (!rows.length) {
      cands.innerHTML = `<p class="warn">Nothing found for “${esc(p.q)}” in Jabodetabek. Try the street plus kelurahan, for example
        “Jalan Sadar Lubang Buaya”, or click the map.</p>`;
      return;
    }
    cands.innerHTML = `<p class="muted">Pick the closest match. Street and area results are approximate.</p><ul class="cands">${rows.map((r, i) =>
      `<li><a href="#" data-cand="${i}">${esc(r.name)}</a> <span class="muted">${esc(r.type || '')}</span></li>`).join('')}</ul>`;
    cands.onclick = (e) => {
      const a = e.target.closest('[data-cand]');
      if (!a) return;
      e.preventDefault();
      const r = rows[+a.dataset.cand];
      const [s, n, w, ea] = r.bbox;
      const acc = Math.min(1500, Math.max(40, haversine(s, w, n, ea) / 2));
      check({ lat: r.lat, lon: r.lon, acc, source: 'search', label: r.name.split(',').slice(0, 2).join(','), query: text });
    };
  } catch (e) {
    cands.innerHTML = `<p class="warn">Address search failed: ${esc(e.message)}. Paste coordinates or click the map instead.</p>`;
  }
}

$('#form').addEventListener('submit', (e) => { e.preventDefault(); submit($('#q').value); });

$('#gps').addEventListener('click', () => {
  if (!navigator.geolocation) return;
  $('#cands').innerHTML = '<p class="muted">Waiting for GPS…</p>';
  navigator.geolocation.getCurrentPosition(
    (p) => check({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, source: 'gps', label: 'My location' }),
    (err) => { $('#cands').innerHTML = `<p class="warn">GPS not available: ${esc(err.message)}</p>`; },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
});

document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.id === 'copy-summary') { await copy(summaryText(), t); }
  else if (t.id === 'copy-link') { await copy(location.href, t); }
  else if (t.dataset.copy) { await copy(t.dataset.copy, t); }
  else if (t.id === 'show-zoning') { map.addLayer(zoningLayer); map.setView([st.pt.lat, st.pt.lon], Math.max(16, map.getZoom())); }
  else if (t.dataset.retry) { check({ ...st.pt }); }
  else if (t.dataset.delDest) {
    const d = destinations(); d.splice(+t.dataset.delDest, 1); save('hlc.dest', d); check({ ...st.pt });
  } else if (t.dataset.hist) {
    e.preventDefault();
    const x = load('hlc.history', [])[+t.dataset.hist];
    if (x) check({ lat: x.lat, lon: x.lon, acc: x.acc, source: 'history', label: x.label });
  } else if (t.id === 'clear-history') { save('hlc.history', []); renderHistory(); }
});

document.addEventListener('submit', (e) => {
  if (e.target.id !== 'dest-form') return;
  e.preventDefault();
  const f = new FormData(e.target), p = parseInput(String(f.get('where')));
  if (p.kind !== 'coord') { alertInline(e.target, 'Paste coordinates or a Google Maps link that has them.'); return; }
  const d = destinations(); d.push({ name: String(f.get('name')).trim().slice(0, 40), lat: p.lat, lon: p.lon });
  save('hlc.dest', d);
  check({ ...st.pt });
});

function alertInline(el, msg) {
  let n = el.nextElementSibling;
  if (!n || !n.classList.contains('warn')) { n = document.createElement('p'); n.className = 'warn'; el.after(n); }
  n.textContent = msg;
}

async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1500);
}

document.addEventListener('focusout', () => setTimeout(() => { if (renderLater) render(); }, 0));

$('#about').addEventListener('click', () => $('#about-box').toggleAttribute('hidden'));

// ---------------------------------------------------------------- start

renderHistory();
fetch('data/meta.json').then((r) => r.json()).then((m) => { $('#built').textContent = `Bundled data built ${m.dibuat}.`; }).catch(() => {});
const qp = new URLSearchParams(location.search);
if (qp.has('lat') && qp.has('lon')) {
  check({ lat: +qp.get('lat'), lon: +qp.get('lon'), acc: +(qp.get('acc') || 0), source: 'link', label: qp.get('label') || '' });
} else if (qp.has('q')) {
  $('#q').value = qp.get('q');
  submit(qp.get('q'));
}
