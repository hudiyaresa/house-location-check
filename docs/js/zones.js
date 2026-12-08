// Sub-zone codes in the DKI Jakarta RDTR 2022 (Pergub 31/2022), named as in Permen ATR/BPN 14/2021.
// level: ok = housing zone, check = housing may be allowed with conditions, risk = not for private houses.

export const ZONES = {
  'R-1': ['Perumahan Kepadatan Sangat Tinggi', 'Housing, very high density', 'ok'],
  'R-2': ['Perumahan Kepadatan Tinggi', 'Housing, high density', 'ok'],
  'R-3': ['Perumahan Kepadatan Sedang', 'Housing, medium density', 'ok'],
  'R-4': ['Perumahan Kepadatan Rendah', 'Housing, low density', 'ok'],
  'K-1': ['Perdagangan dan Jasa Skala Kota', 'Commerce and services, city scale', 'check'],
  'K-2': ['Perdagangan dan Jasa Skala WP', 'Commerce and services, district scale', 'check'],
  'K-3': ['Perdagangan dan Jasa Skala SWP', 'Commerce and services, sub-district scale', 'check'],
  'KT': ['Perkantoran', 'Offices', 'check'],
  'W': ['Pariwisata', 'Tourism', 'check'],
  'SPU-1': ['Sarana Pelayanan Umum Skala Kota', 'Public facilities, city scale', 'risk'],
  'SPU-2': ['Sarana Pelayanan Umum Skala Kecamatan', 'Public facilities, kecamatan scale', 'risk'],
  'SPU-3': ['Sarana Pelayanan Umum Skala Kelurahan', 'Public facilities, kelurahan scale', 'risk'],
  'RTH-1': ['Rimba Kota', 'Green open space: urban forest', 'risk'],
  'RTH-2': ['Taman Kota', 'Green open space: city park', 'risk'],
  'RTH-3': ['Taman Kecamatan', 'Green open space: kecamatan park', 'risk'],
  'RTH-4': ['Taman Kelurahan', 'Green open space: kelurahan park', 'risk'],
  'RTH-5': ['Taman RW', 'Green open space: RW park', 'risk'],
  'RTH-6': ['Taman RT', 'Green open space: RT park', 'risk'],
  'RTH-7': ['Pemakaman', 'Green open space: cemetery', 'risk'],
  'RTH-8': ['Jalur Hijau', 'Green belt (jalur hijau)', 'risk'],
  'PS': ['Perlindungan Setempat', 'Local protection zone (river, lake or beach setback)', 'risk'],
  'BA': ['Badan Air', 'Water body', 'risk'],
  'BJ': ['Badan Jalan', 'Road', 'road'],
  'HK': ['Pertahanan dan Keamanan', 'Defence and security land', 'risk'],
  'KPI': ['Kawasan Peruntukan Industri', 'Industrial area', 'risk'],
  'PTL': ['Pembangkitan Tenaga Listrik', 'Power plant', 'risk'],
  'TR': ['Transportasi', 'Transport facility', 'risk'],
  'IK-2': ['Perikanan Budi Daya', 'Aquaculture', 'risk'],
  'P-2': ['Hortikultura', 'Horticulture', 'risk'],
  'HL': ['Hutan Lindung', 'Protected forest', 'risk'],
  'HP': ['Hutan Produksi Tetap', 'Production forest', 'risk'],
  'HP/BA': ['Hutan Produksi Tetap / Badan Air', 'Production forest / water', 'risk'],
  'HP/BJ': ['Hutan Produksi Tetap / Badan Jalan', 'Production forest / road', 'risk'],
  'CA': ['Cagar Alam', 'Nature reserve', 'risk'],
  'SM': ['Suaka Margasatwa', 'Wildlife reserve', 'risk'],
  'TN': ['Taman Nasional', 'National park', 'risk'],
  'TWA': ['Taman Wisata Alam', 'Nature tourism park', 'risk'],
  'EM': ['Ekosistem Mangrove', 'Mangrove ecosystem', 'risk'],
  'TPK': ['Taman Pulau Kecil', 'Small island park', 'risk'],
};

export function zoneInfo(code) {
  const z = ZONES[(code || '').trim()];
  if (z) return { code, id: z[0], en: z[1], level: z[2] };
  const base = (code || '').split('-')[0];
  if (base === 'R') return { code, id: 'Perumahan', en: 'Housing', level: 'ok' };
  if (base === 'RTH') return { code, id: 'Ruang Terbuka Hijau', en: 'Green open space', level: 'risk' };
  return { code, id: code || 'unknown', en: 'Unknown sub-zone code', level: 'check' };
}

// KDB, KLB and KDH come as long text with alternatives per plot size. Turn them into rows.
export function intensityRows(attrs) {
  const out = [];
  for (const [key, label] of [['KDB', 'Max building coverage (KDB, %)'], ['KLB', 'Max floor area ratio (KLB)'],
    ['KDH', 'Min green area (KDH, %)'], ['KTB', 'Max basement coverage (KTB, %)'], ['GSB', 'Building setback (GSB, m)']]) {
    const v = attrs[key];
    if (v == null || String(v).trim() === '' || String(v).trim() === '-') continue;
    const parts = String(v).split(/\s*,?\s*-\s+(?=Luas)/).map((s) => s.replace(/^-\s*/, '').trim()).filter(Boolean);
    out.push({ label, parts });
  }
  return out;
}
