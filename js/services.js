// Live public services. Every call has a timeout, and hosts with a usage policy get a gap between calls.
import { utm48s } from './geo.js';

export const BOX = { s: -6.75, w: 106.40, n: -6.05, e: 107.35 };
export const TILE = 0.05;

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const PHOTON = 'https://photon.komoot.io/api/';
const OSRM_CAR = 'https://router.project-osrm.org';
const OSRM_FOOT = 'https://routing.openstreetmap.de/routed-foot';
const INARISK = 'https://gis.bnpb.go.id/server/rest/services/inarisk';
const ELEVATION = 'https://api.open-meteo.com/v1/elevation';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
export const ZONING = 'https://jakartasatu.jakarta.go.id/server/rest/services/GISTARU/RDTR_GISTARU/MapServer';

const nextSlot = {};
async function spaced(host, gap) {
  const now = Date.now();
  const slot = Math.max(now, nextSlot[host] || 0);
  nextSlot[host] = slot + gap;
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}

export async function getJSON(url, { gap = 0, timeout = 25000, init = {} } = {}) {
  const host = new URL(url).host;
  if (gap) await spaced(host, gap);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { ...init, signal: ctl.signal });
    if (!r.ok) throw new Error(`${host} answered ${r.status}`);
    const text = await r.text();
    try { return JSON.parse(text); } catch { throw new Error(`${host} is busy or sent an error page`); }
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${host} did not answer in ${timeout / 1000} s`);
    if (e instanceof TypeError) throw new Error(`${host} could not be reached`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const qs = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

// ---------------------------------------------------------------- static data

const tileCache = new Map();
let tileList;
export async function loadTile(key) {
  tileList ||= loadFile('meta.json').then((m) => new Set(m.ada || [])).catch(() => null);
  const have = await tileList;
  if (have && !have.has(key)) return { p: {}, l: {} };
  if (!tileCache.has(key)) {
    tileCache.set(key, fetch(`data/t/${key}.json`).then((r) => (r.ok ? r.json() : { p: {}, l: {} }))
      .catch(() => ({ p: {}, l: {} })));
  }
  return tileCache.get(key);
}

export function tileKeysAround(lat, lon, ring = 1) {
  const r0 = Math.floor((lat - BOX.s) / TILE), c0 = Math.floor((lon - BOX.w) / TILE), keys = [];
  for (let r = r0 - ring; r <= r0 + ring; r++) for (let c = c0 - ring; c <= c0 + ring; c++) keys.push(`${r}_${c}`);
  return keys;
}

const fileCache = new Map();
export function loadFile(name) {
  if (!fileCache.has(name)) fileCache.set(name, fetch(`data/${name}`).then((r) => {
    if (!r.ok) throw new Error(`data/${name}: ${r.status}`);
    return r.json();
  }));
  return fileCache.get(name);
}

// ---------------------------------------------------------------- geocoding

const VIEWBOX = `${BOX.w},${BOX.n},${BOX.e},${BOX.s}`;

export async function geocode(q) {
  const url = `${NOMINATIM}/search?${qs({ q, format: 'jsonv2', countrycodes: 'id', viewbox: VIEWBOX, bounded: 1,
    limit: 6, addressdetails: 1, 'accept-language': 'id' })}`;
  let rows = [];
  try {
    rows = (await getJSON(url, { gap: 1100 })).map((r) => ({
      lat: +r.lat, lon: +r.lon, name: r.display_name.replace(/, Indonesia$/, ''), type: r.type,
      bbox: r.boundingbox.map(Number), source: 'Nominatim',
    }));
  } catch (e) { console.warn('nominatim', e.message); }
  if (rows.length) return rows;
  // Photon is more forgiving with typos and partial names.
  const p = await getJSON(`${PHOTON}?${qs({ q, limit: 6, bbox: `${BOX.w},${BOX.s},${BOX.e},${BOX.n}` })}`, { gap: 500 });
  return p.features.map((f) => {
    const pr = f.properties, [lon, lat] = f.geometry.coordinates;
    const name = [pr.name, pr.street, pr.district, pr.city || pr.county, pr.state].filter(Boolean)
      .filter((v, i, a) => a.indexOf(v) === i).join(', ');
    const ext = pr.extent; // [minLon, maxLat, maxLon, minLat]
    return { lat, lon, name, type: pr.osm_value, source: 'Photon',
      bbox: ext ? [ext[3], ext[1], ext[0], ext[2]] : [lat, lat, lon, lon] };
  });
}

export async function reverse(lat, lon) {
  const url = `${NOMINATIM}/reverse?${qs({ lat, lon, format: 'jsonv2', zoom: 18, addressdetails: 1, 'accept-language': 'id' })}`;
  return getJSON(url, { gap: 1100 });
}

// ---------------------------------------------------------------- routing

function coords(list) { return list.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';'); }

// One origin to many destinations. Returns [{m, s}] in the same order (null when unreachable).
export async function table(profile, origin, dests) {
  if (!dests.length) return [];
  const base = profile === 'foot' ? OSRM_FOOT : OSRM_CAR;
  const out = [];
  for (let i = 0; i < dests.length; i += 90) {
    const part = dests.slice(i, i + 90);
    const url = `${base}/table/v1/driving/${coords([origin, ...part])}?sources=0&annotations=duration,distance`;
    const d = await getJSON(url, { gap: 1100, timeout: 30000 });
    if (d.code !== 'Ok') throw new Error(`routing: ${d.code}`);
    part.forEach((_, j) => {
      const s = d.durations[0][j + 1], m = d.distances[0][j + 1];
      out.push(s == null ? null : { s, m });
    });
  }
  return out;
}

export async function nearestRoad(profile, p) {
  const base = profile === 'foot' ? OSRM_FOOT : OSRM_CAR;
  const d = await getJSON(`${base}/nearest/v1/driving/${coords([p])}?number=1`, { gap: 1100 });
  const w = d.waypoints && d.waypoints[0];
  return w ? { m: w.distance, name: w.name, lat: w.location[1], lon: w.location[0] } : null;
}

export async function route(a, b) {
  const d = await getJSON(`${OSRM_CAR}/route/v1/driving/${coords([a, b])}?overview=simplified&geometries=geojson`,
    { gap: 1100, timeout: 30000 });
  const r = d.routes && d.routes[0];
  return r ? { m: r.distance, s: r.duration, line: r.geometry.coordinates.map(([lo, la]) => [la, lo]) } : null;
}

// ---------------------------------------------------------------- hazards and terrain

// InaRISK hazard index, 0 to 1. null means the point is outside the mapped hazard area.
export async function inarisk(layer, lat, lon) {
  const geometry = JSON.stringify({ x: lon, y: lat, spatialReference: { wkid: 4326 } });
  const url = `${INARISK}/${layer}/ImageServer/getSamples?${qs({ geometry, geometryType: 'esriGeometryPoint',
    returnFirstValueOnly: true, f: 'json' })}`;
  const d = await getJSON(url, { timeout: 30000 });
  if (d.error) throw new Error(`InaRISK: ${d.error.message}`);
  const v = d.samples && d.samples[0] && d.samples[0].value;
  return v === '' || v == null || v === 'NoData' ? null : parseFloat(v);
}

// The same index from the copy bundled in data/ (value x 250 per 0.001 degree cell, 255 = no data).
const grids = {};
export async function hazardFromCopy(kind, lat, lon) {
  const h = (await loadFile('meta.json')).inarisk;
  if (!h || !h.file[kind]) return undefined;
  grids[kind] ||= fetch(`data/${h.file[kind]}`).then((r) => {
    if (!r.ok) throw new Error(`data/${h.file[kind]}: ${r.status}`);
    return r.arrayBuffer();
  }).then((b) => new Uint8Array(b));
  const g = await grids[kind];
  const r = Math.floor((h.utara - lat) / h.sel), c = Math.floor((lon - h.barat) / h.sel);
  if (r < 0 || c < 0 || r >= h.tinggi || c >= h.lebar) return undefined;
  const v = g[r * h.lebar + c];
  return { v: v === 255 ? null : v / 250, date: h[`diunduh_${kind}`] };
}

export async function elevations(points) {
  const url = `${ELEVATION}?latitude=${points.map((p) => p.lat.toFixed(5)).join(',')}` +
    `&longitude=${points.map((p) => p.lon.toFixed(5)).join(',')}`;
  const d = await getJSON(url, { timeout: 20000 });
  if (!d.elevation) throw new Error('elevation service gave no data');
  return d.elevation;
}

// ---------------------------------------------------------------- roads next to the point (OSM, live)

export async function roadsAround(lat, lon, radius = 45) {
  const q = `[out:json][timeout:20];way(around:${radius},${lat},${lon})[highway];out tags geom;`;
  let last;
  for (const base of OVERPASS) {
    try {
      const d = await getJSON(`${base}?data=${encodeURIComponent(q)}`, { timeout: 22000 });
      return d.elements || [];
    } catch (e) { last = e; }
  }
  throw last;
}

// ---------------------------------------------------------------- DKI zoning (Jakarta Satu, RDTR 2022)

// The service fails when some fields are asked together, so each group is asked on its own.
// It also fails at random on the same query, so each group is retried a few times.
const ZONE_FIELDS = [['KODSZN'], ['KDB', 'KLB', 'KDH', 'GSB'], ['KTB'], ['NAMSZN'], ['WADMKD', 'WADMKC']];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function askZone(lat, lon, fields, tries) {
  const [x, y] = utm48s(lat, lon);
  const url = `${ZONING}/0/query?${qs({ geometry: `${x.toFixed(1)},${y.toFixed(1)}`, geometryType: 'esriGeometryPoint',
    spatialRel: 'esriSpatialRelIntersects', outFields: fields.join(','), returnGeometry: false, f: 'json' })}`;
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const d = await getJSON(url, { timeout: 30000 });
      if (!d.error) return d;
      last = new Error(`Jakarta Satu: ${d.error.message}`);
    } catch (e) { last = e; }
    await wait(700 * (i + 1));
  }
  throw last;
}

export async function dkiZoning(lat, lon) {
  const res = await Promise.allSettled(ZONE_FIELDS.map((f, i) => askZone(lat, lon, f, i === 0 ? 6 : 3)));
  const first = res[0];
  if (first.status === 'rejected') throw first.reason;
  if (!first.value.features.length) return null;
  const attrs = {};
  for (const r of res) {
    if (r.status === 'fulfilled' && r.value.features && r.value.features[0]) Object.assign(attrs, r.value.features[0].attributes);
  }
  return attrs;
}

// Sub-zone codes at several points (used when the pin falls on a road, to see the plots on either side).
export async function dkiZoneCodes(points) {
  const res = await Promise.allSettled(points.map((p) => askZone(p.lat, p.lon, ['KODSZN'], 3)));
  return res.map((r) => (r.status === 'fulfilled' && r.value.features[0] ? r.value.features[0].attributes.KODSZN : null));
}

export function zoningImageUrl(bounds, size) {
  return `${ZONING}/export?${qs({ bbox: `${bounds.getWest()},${bounds.getSouth()},${bounds.getEast()},${bounds.getNorth()}`,
    bboxSR: 4326, imageSR: 3857, size: `${size.x},${size.y}`, format: 'png32', transparent: true, f: 'image' })}`;
}
