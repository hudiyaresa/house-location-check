// Turn what the user pasted into either a coordinate or a text to geocode.
// Accepted: "-6.2946, 106.9030", "106.9030 -6.2946" (swapped), DMS like 6°17'40.6"S 106°54'10.8"E,
// and Google Maps / OpenStreetMap URLs that carry the coordinate.

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';

function valid(lat, lon) {
  return isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function pair(a, b) {
  a = parseFloat(a); b = parseFloat(b);
  if (!valid(a, b) && !valid(b, a)) return null;
  // In Indonesia latitude is small and negative, longitude is around 95 to 141.
  if (Math.abs(a) > 90 || (Math.abs(a) > 20 && Math.abs(b) <= 20)) [a, b] = [b, a];
  return valid(a, b) ? { lat: a, lon: b } : null;
}

function dms(text) {
  // N/S (Indonesian U/S) mark latitude, E/W (Indonesian T/B) mark longitude.
  const re = /(\d{1,3})\s*°\s*(\d{1,2})\s*['′]\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|'')?\s*([NSEWUTBnsewutb])/g;
  const parts = [...text.matchAll(re)];
  if (parts.length < 2) return null;
  const val = (m) => {
    const v = +m[1] + +m[2] / 60 + parseFloat(m[3].replace(',', '.')) / 3600;
    const h = m[4].toUpperCase();
    return { v: h === 'S' || h === 'W' || h === 'B' ? -v : v, isLat: 'NSU'.includes(h) };
  };
  const [p, q] = parts.slice(0, 2).map(val);
  return p.isLat ? pair(p.v, q.v) : pair(q.v, p.v);
}

export function parseInput(raw) {
  const text = (raw || '').trim();
  if (!text) return { kind: 'empty' };

  if (/maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs/i.test(text)) {
    return { kind: 'shortlink' };
  }

  if (/^https?:\/\//i.test(text) || /google\.[a-z.]+\/maps|openstreetmap\.org/i.test(text)) {
    let u = text;
    try { u = decodeURIComponent(text); } catch { /* keep as is */ }
    const tries = [
      new RegExp(`!3d${NUM}!4d${NUM}`),                       // place pin
      new RegExp(`[?&](?:q|query|ll|destination|daddr|center)=${NUM},\\s*${NUM}`),
      new RegExp(`/(?:place|search|dir)/${NUM},\\s*\\+?${NUM}`),
      new RegExp(`[?&]mlat=${NUM}&mlon=${NUM}`),               // openstreetmap.org marker
      new RegExp(`#map=\\d+/${NUM}/${NUM}`),                   // openstreetmap.org view
      new RegExp(`@${NUM},${NUM}`),                            // map view centre (less exact)
    ];
    for (let i = 0; i < tries.length; i++) {
      const m = u.match(tries[i]);
      if (m) {
        const p = pair(m[1], m[2]);
        if (p) return { kind: 'coord', ...p, approx: i === tries.length - 1 };
      }
    }
    return { kind: 'url-without-coordinate' };
  }

  const d = dms(text);
  if (d) return { kind: 'coord', ...d };

  const m = text.match(new RegExp(`^\\s*${NUM}\\s*[,;/\\s]\\s*${NUM}\\s*$`));
  if (m) {
    const p = pair(m[1], m[2]);
    if (p) return { kind: 'coord', ...p };
  }
  // Indonesian decimal comma: "-6,2946 106,9030"
  const c = text.match(/^\s*(-?\d{1,3},\d+)\s*[;/\s]\s*(-?\d{1,3},\d+)\s*$/);
  if (c) {
    const p = pair(c[1].replace(',', '.'), c[2].replace(',', '.'));
    if (p) return { kind: 'coord', ...p };
  }
  return { kind: 'text', q: normaliseAddress(text) };
}

// Expand the abbreviations people use in listings so the geocoder understands them.
export function normaliseAddress(t) {
  return t
    .replace(/\bjl?n?\.\s*/gi, 'Jalan ')
    .replace(/\bjln\b\s*/gi, 'Jalan ')
    .replace(/\bgg\.?\s+/gi, 'Gang ')
    .replace(/\bperum\.?\s+/gi, 'Perumahan ')
    .replace(/\bkel\.?\s+/gi, '')
    .replace(/\bkec\.?\s+/gi, '')
    .replace(/\bkab\.?\s+/gi, 'Kabupaten ')
    .replace(/\s+/g, ' ')
    .trim();
}
