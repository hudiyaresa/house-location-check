// Small geometry helpers. Distances in metres. Coordinates are [lat, lon] unless noted.
// Lines and rings from the data tiles are flat arrays: [lat1, lon1, lat2, lon2, ...].

const RAD = Math.PI / 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(a));
}

// Local flat projection around (lat0, lon0). Good to well under 1% within a few km.
export function projector(lat0, lon0) {
  const kx = 111320 * Math.cos(lat0 * RAD), ky = 110540;
  return {
    xy: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky],
    ll: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

// Nearest point on a flat polyline to the projector origin.
export function nearestOnFlat(flat, P) {
  let best = { d: Infinity, lat: 0, lon: 0 };
  let [ax, ay] = P.xy(flat[0], flat[1]);
  if (flat.length === 2) {
    const d = Math.hypot(ax, ay);
    return { d, lat: flat[0], lon: flat[1] };
  }
  for (let i = 2; i < flat.length; i += 2) {
    const [bx, by] = P.xy(flat[i], flat[i + 1]);
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, py = ay + t * dy, d = Math.hypot(px, py);
    if (d < best.d) {
      const [lat, lon] = P.ll(px, py);
      best = { d, lat, lon };
    }
    ax = bx; ay = by;
  }
  return best;
}

export function pointInRing(lat, lon, flat) {
  let inside = false;
  for (let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2) {
    const yi = flat[i], xi = flat[i + 1], yj = flat[j], xj = flat[j + 1];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// polygon = [outerRing, hole1, ...]
export function pointInPolygon(lat, lon, polygon) {
  if (!pointInRing(lat, lon, polygon[0])) return false;
  for (let k = 1; k < polygon.length; k++) if (pointInRing(lat, lon, polygon[k])) return false;
  return true;
}

// WGS84 to UTM zone 48S (EPSG:32748), the system Jakarta Satu stores its zoning in.
export function utm48s(lat, lon) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9996;
  const la = lat * RAD, lo = lon * RAD, lo0 = 105 * RAD;
  const N = a / Math.sqrt(1 - e2 * Math.sin(la) ** 2), T = Math.tan(la) ** 2, C = ep2 * Math.cos(la) ** 2;
  const A = Math.cos(la) * (lo - lo0);
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * la
    - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * la)
    + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * la)
    - (35 * e2 ** 3 / 3072) * Math.sin(6 * la));
  const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
  const y = k0 * (M + N * Math.tan(la) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24
    + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720)) + 10000000;
  return [x, y];
}

// Point at a distance (m) and bearing (degrees) from a start point.
export function offset(lat, lon, dist, bearing) {
  const P = projector(lat, lon);
  return P.ll(dist * Math.sin(bearing * RAD), dist * Math.cos(bearing * RAD));
}

export function fmtDist(m) {
  if (m == null || !isFinite(m)) return '';
  if (m < 1000) return `${Math.round(m / 10) * 10 || Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

export function fmtMin(s) {
  if (s == null || !isFinite(s)) return '';
  const m = Math.max(1, Math.round(s / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
