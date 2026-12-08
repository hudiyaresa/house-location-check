"""Build the static data the site reads (docs/data/).

Sources:
  - OpenStreetMap through Overpass: rail stations, bus stops and BRT stations, markets, supermarkets, malls,
    hospitals, clinics, minimarkets, places of worship, rivers, lakes, railways, power lines and toll roads.
  - sumber/gardu_tol.csv: toll booths that were route-tested one by one (entrance toward Senayan, entrance away from
    Senayan, exit, mainline plaza). Made by the shortlist-housing pipeline.
  - sumber/sekolah.parquet: schools from Kemendikdasmen and Kemenag, as published by datawan-labs/schools.
  - sumber/sekolah_peringkat.js (optional): rank labels from the nearby-school-listings map.
  - sumber/banjir_rt.js: BPBD DKI flood history per RT 2021 to 2024 (Jakarta Satu), RTs with a record only.
  - sumber/banjir_bernama.csv and banjir_sumber.csv: housing estates reported flooded in the news, with links.
  - BNPB InaRISK flood and landslide hazard index, exported once as a 0.001 degree grid, so the page still has an
    answer when the live service does not respond.

Everything is cut into 0.05 degree tiles so the page only loads the area around the point it checks.

    python bangun_data.py              # build, reuse cached Overpass answers in cache/
    python bangun_data.py --segar      # ask Overpass again
    python bangun_data.py --sumber D   # read the input files from folder D
    python bangun_data.py --pbf java-latest.osm.pbf   # read a Geofabrik extract instead of asking Overpass
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import math
import re
import time
from collections import defaultdict
from pathlib import Path

import duckdb
import numpy as np
import pyarrow.parquet as pq
import requests
import shapely
from PIL import Image
from shapely.geometry import LineString

HERE = Path(__file__).resolve().parent
DOCS = HERE / "docs"
DATA = DOCS / "data"
CACHE = HERE / "cache"

S, W, N, E = -6.75, 106.40, -6.05, 107.35          # same box as folder 28
TILE = 0.05
BOX = f"{S},{W},{N},{E}"

SUMBER = HERE / "sumber"     # set by --sumber

OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]
UA = {"User-Agent": "house-location-check/0.1 (static data build, run by hand a few times a year)"}

Q = {
    "transit": f"""[out:json][timeout:300];
(nwr["railway"~"^(station|halt)$"]({BOX});
 nwr["public_transport"="station"]({BOX});
 nwr["amenity"="bus_station"]({BOX});
 node["highway"="bus_stop"]({BOX});
 node["public_transport"="platform"]["bus"="yes"]({BOX}););
out center;""",
    "kebutuhan": f"""[out:json][timeout:300];
(nwr["amenity"~"^(marketplace|hospital|clinic)$"]({BOX});
 nwr["healthcare"="centre"]({BOX});
 nwr["shop"~"^(supermarket|mall|department_store|convenience)$"]({BOX});
 nwr["amenity"="place_of_worship"]({BOX}););
out center;""",
    "garis": f"""[out:json][timeout:300];
(way["railway"="rail"]({BOX});
 way["power"="line"]({BOX}););
out geom;""",
    "sungai": f"""[out:json][timeout:300];
(way["waterway"~"^(river|canal|stream)$"]({BOX});
 way["highway"="motorway"]({BOX}););
out geom;""",
    "air": f"""[out:json][timeout:300];
(way["natural"="water"]({BOX});
 relation["natural"="water"]({BOX}););
out geom;""",
}


# ---------------------------------------------------------------- fetching

GRID = {"transit": (1, 1), "kebutuhan": (4, 5), "garis": (2, 3), "sungai": (2, 3), "air": (3, 4)}


def ambil_satu(berkas: Path, q: str, segar: bool) -> list[dict]:
    if berkas.exists() and not segar:
        return json.loads(berkas.read_text(encoding="utf-8"))["elements"]
    berkas.parent.mkdir(parents=True, exist_ok=True)
    for coba in range(8):
        url = OVERPASS[coba % len(OVERPASS)]
        host = url.split("/")[2]
        try:
            r = requests.post(url, data={"data": q}, headers=UA, timeout=420)
            if r.status_code in (429, 502, 503, 504):
                tunggu = 20 * (coba + 1)
                print(f"    {host} answered {r.status_code}, waiting {tunggu} s")
                time.sleep(tunggu)
                continue
            r.raise_for_status()
            try:
                data = r.json()
            except ValueError:
                print(f"    {host} sent no JSON: {r.text[:120]!r}")
                time.sleep(20)
                continue
            if data.get("remark") and "error" in data["remark"].lower():
                print("    remark:", data["remark"][:200])
                time.sleep(30)
                continue
            berkas.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            time.sleep(5)
            return data["elements"]
        except requests.RequestException as e:
            print(f"    failed ({coba + 1}) {host}: {str(e)[:150]}")
            time.sleep(20 * (coba + 1))
    raise SystemExit(f"Overpass did not answer for {berkas.name}. Run again later; finished cells are kept.")


def overpass(nama: str, segar: bool) -> list[dict]:
    """Ask Overpass cell by cell (big boxes time out), cache each cell, and merge without duplicates."""
    baris, kolom = GRID[nama]
    hasil: dict[tuple, dict] = {}
    for i in range(baris):
        for j in range(kolom):
            s_, n_ = S + (N - S) * i / baris, S + (N - S) * (i + 1) / baris
            w_, e_ = W + (E - W) * j / kolom, W + (E - W) * (j + 1) / kolom
            kotak = f"{s_:.4f},{w_:.4f},{n_:.4f},{e_:.4f}"
            berkas = CACHE / "overpass" / (f"{nama}.json" if baris * kolom == 1 else f"{nama}_{i}_{j}.json")
            for el in ambil_satu(berkas, Q[nama].replace(BOX, kotak), segar):
                hasil[(el["type"], el["id"])] = el
    print(f"  {nama}: {len(hasil)} elements")
    return list(hasil.values())


# ---------------------------------------------------------------- reading a Geofabrik extract instead

POI = """(tags['railway'] IN ('station','halt') OR tags['public_transport'] = 'station'
  OR tags['amenity'] IN ('bus_station','marketplace','hospital','clinic','place_of_worship')
  OR tags['healthcare'] = 'centre' OR tags['shop'] IN ('supermarket','mall','department_store','convenience'))"""
GARIS = """(tags['railway'] = 'rail' OR tags['power'] = 'line' OR tags['waterway'] IN ('river','canal','stream')
  OR tags['highway'] = 'motorway' OR tags['natural'] = 'water')"""
HALTE = """(tags['highway'] = 'bus_stop' OR (tags['public_transport'] = 'platform' AND tags['bus'] = 'yes'))"""


def kelompok(tags: dict, jenis: str) -> list[str]:
    """Which Overpass query (see Q) this element would have come from."""
    g = tags.get
    out = []
    if g("railway") in ("station", "halt") or g("public_transport") == "station" or g("amenity") == "bus_station" \
            or (jenis == "node" and (g("highway") == "bus_stop" or (g("public_transport") == "platform" and g("bus") == "yes"))):
        out.append("transit")
    if g("amenity") in ("marketplace", "hospital", "clinic", "place_of_worship") or g("healthcare") == "centre" \
            or g("shop") in ("supermarket", "mall", "department_store", "convenience"):
        out.append("kebutuhan")
    if jenis == "way" and (g("railway") == "rail" or g("power") == "line"):
        out.append("garis")
    if jenis == "way" and (g("waterway") in ("river", "canal", "stream") or g("highway") == "motorway"):
        out.append("sungai")
    if g("natural") == "water" and jenis in ("way", "relation"):
        out.append("air")
    return out


def elemen_dari_pbf(pbf: Path) -> dict[str, list[dict]]:
    """Read an .osm.pbf with DuckDB (spatial ST_ReadOSM) into the same shape as Overpass answers, cut to the box."""
    simpan = CACHE / "pbf" / f"{pbf.stem}.elemen.json"
    if simpan.exists() and simpan.stat().st_mtime > pbf.stat().st_mtime:
        return json.loads(simpan.read_text(encoding="utf-8"))
    simpan.parent.mkdir(parents=True, exist_ok=True)
    dbf = CACHE / "pbf" / "osm.duckdb"
    dbf.unlink(missing_ok=True)
    c = duckdb.connect(str(dbf))
    c.execute("INSTALL spatial; LOAD spatial")
    f = pbf.resolve().as_posix()
    t0 = time.time()
    c.execute(f"""CREATE TABLE r AS SELECT id, tags, refs, ref_types, ref_roles FROM ST_ReadOSM('{f}')
                  WHERE kind = 'relation' AND tags['natural'] = 'water'""")
    c.execute("""CREATE TABLE rm AS SELECT id AS rel, unnest(refs) AS ref, unnest(ref_types)::VARCHAR AS t,
                 unnest(ref_roles) AS role FROM r""")
    c.execute(f"""CREATE TABLE w AS SELECT id, tags, refs FROM ST_ReadOSM('{f}')
                  WHERE kind = 'way' AND ({POI} OR {GARIS} OR id IN (SELECT ref FROM rm WHERE t = 'way'))""")
    print(f"  ways and relations read ({time.time() - t0:.0f} s): {c.execute('select count(*) from w').fetchone()[0]} ways")
    c.execute("CREATE TABLE wn AS SELECT id, unnest(refs) AS ref, generate_subscripts(refs, 1) AS pos FROM w")
    c.execute("CREATE TABLE need AS SELECT DISTINCT ref AS id FROM wn")
    c.execute(f"""CREATE TABLE n AS SELECT id, tags, lat, lon FROM ST_ReadOSM('{f}')
                  WHERE kind = 'node' AND (id IN (SELECT id FROM need)
                    OR (lat BETWEEN {S} AND {N} AND lon BETWEEN {W} AND {E} AND ({POI} OR {HALTE})))""")
    print(f"  nodes read ({time.time() - t0:.0f} s)")
    c.execute("""CREATE TABLE wg AS SELECT wn.id, list([n.lat, n.lon] ORDER BY wn.pos) AS pts,
                 min(n.lat) AS s, max(n.lat) AS n_, min(n.lon) AS w, max(n.lon) AS e
                 FROM wn JOIN n ON n.id = wn.ref GROUP BY wn.id""")
    dalam = f"NOT (g.n_ < {S} OR g.s > {N} OR g.e < {W} OR g.w > {E})"
    out: dict[str, list[dict]] = {k: [] for k in Q}
    geo = {}
    for wid, tags, pts in c.execute(f"SELECT w.id, w.tags, g.pts FROM w JOIN wg g USING (id) WHERE {dalam}").fetchall():
        geo[wid] = pts
        tags = dict(tags or {})
        for k in kelompok(tags, "way"):
            if k in ("transit", "kebutuhan"):
                la = sum(p[0] for p in pts) / len(pts)
                lo = sum(p[1] for p in pts) / len(pts)
                out[k].append({"type": "way", "id": wid, "tags": tags, "center": {"lat": la, "lon": lo}})
            else:
                out[k].append({"type": "way", "id": wid, "tags": tags,
                               "geometry": [{"lat": p[0], "lon": p[1]} for p in pts]})
    for nid, tags, la, lo in c.execute(f"""SELECT id, tags, lat, lon FROM n WHERE lat BETWEEN {S} AND {N}
                                           AND lon BETWEEN {W} AND {E} AND cardinality(tags) > 0""").fetchall():
        tags = dict(tags or {})
        for k in kelompok(tags, "node"):
            if k in ("transit", "kebutuhan"):
                out[k].append({"type": "node", "id": nid, "tags": tags, "lat": la, "lon": lo})
    for rid, tags in c.execute("SELECT id, tags FROM r").fetchall():
        anggota = c.execute("SELECT ref, role FROM rm WHERE rel = ? AND t = 'way'", [rid]).fetchall()
        members = [{"type": "way", "ref": ref, "role": role, "geometry": [{"lat": p[0], "lon": p[1]} for p in geo[ref]]}
                   for ref, role in anggota if ref in geo]
        if members:
            out["air"].append({"type": "relation", "id": rid, "tags": dict(tags or {}), "members": members})
    c.close()
    dbf.unlink(missing_ok=True)
    print("  " + ", ".join(f"{k} {len(v)}" for k, v in out.items()) + f" ({time.time() - t0:.0f} s)")
    simpan.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


# ---------------------------------------------------------------- helpers

def r5(x: float) -> float:
    return round(x, 5)


def bersih(teks: str | None) -> str:
    return re.sub(r"\s+", " ", (teks or "").replace("–", "-").replace("—", "-")).strip()


def kunci_tile(lat: float, lon: float) -> str | None:
    if not (S <= lat < N and W <= lon < E):
        return None
    return f"{int((lat - S) // TILE)}_{int((lon - W) // TILE)}"


def pusat(e: dict) -> tuple[float, float] | None:
    if "lat" in e:
        return e["lat"], e["lon"]
    if "center" in e:
        return e["center"]["lat"], e["center"]["lon"]
    return None


class Tiles:
    def __init__(self) -> None:
        self.t: dict[str, dict] = defaultdict(lambda: {"p": defaultdict(list), "l": defaultdict(list)})
        self.n: dict[str, int] = defaultdict(int)

    def titik(self, kat: str, lat: float, lon: float, nama: str, info: str = "") -> None:
        k = kunci_tile(lat, lon)
        if k:
            self.t[k]["p"][kat].append([r5(lat), r5(lon), nama, info])
            self.n[kat] += 1

    def garis(self, kat: str, coords: list[tuple[float, float]], nama: str, info: str = "",
              toleransi: float = 0.00002) -> None:
        """coords are (lon, lat). The line is simplified, then cut into one piece per tile (by segment midpoint)."""
        if len(coords) < 2:
            return
        g = LineString(coords).simplify(toleransi, preserve_topology=False)
        pts = list(g.coords)
        potong: list[tuple[str, list]] = []
        for a, b in zip(pts, pts[1:]):
            k = kunci_tile((a[1] + b[1]) / 2, (a[0] + b[0]) / 2)
            if k is None:
                continue
            if potong and potong[-1][0] == k and potong[-1][1][-1] == a:
                potong[-1][1].append(b)
            else:
                potong.append((k, [a, b]))
        for k, ps in potong:
            flat = []
            for lo, la in ps:
                flat += [r5(la), r5(lo)]
            self.t[k]["l"][kat].append([nama, info, flat])
        if potong:
            self.n[kat] += 1

    def tulis(self, folder: Path) -> int:
        folder.mkdir(parents=True, exist_ok=True)
        for f in folder.glob("*.json"):
            f.unlink()
        total = 0
        for k, isi in self.t.items():
            teks = json.dumps({"p": isi["p"], "l": isi["l"]}, ensure_ascii=False, separators=(",", ":"))
            (folder / f"{k}.json").write_text(teks, encoding="utf-8")
            total += len(teks.encode())
        return total


# ---------------------------------------------------------------- classification

def moda_stasiun(t: dict) -> str | None:
    teks = " ".join(t.get(x, "") for x in ("network", "operator", "name")).lower()
    if t.get("station") == "subway" or t.get("subway") == "yes" or "mrt" in teks:
        return "MRT"
    if t.get("station") == "light_rail" or t.get("light_rail") == "yes" or "lrt" in teks:
        return "LRT"
    if "kereta cepat" in teks or "whoosh" in teks or "kcic" in teks or t.get("highspeed") == "yes":
        return "Whoosh"
    if "railink" in teks or "bandara" in teks or "airport" in teks:
        return "Airport rail"
    if t.get("station") in ("monorail", "funicular"):
        return None
    if "commuter" in teks:
        return "KRL"
    if t.get("railway") in ("station", "halt") or t.get("train") == "yes":
        return "Train"
    return None


BUS = [("mikrotrans", "Mikrotrans"), ("jak lingko", "Mikrotrans"), ("jaklingko", "Mikrotrans"),
       ("transjakarta", "TransJakarta"), ("trans jakarta", "TransJakarta"),
       ("brt tangerang", "Trans Tangerang"), ("trans tangerang", "Trans Tangerang"), ("trans depok", "Trans Depok"),
       ("bsd link", "BSD Link"), ("wibawa mukti", "Trans Wibawa Mukti"), ("patriot", "Trans Patriot"),
       ("biskita", "Biskita"), ("trans pakuan", "Biskita"), ("angkutan tangerang", "Angkutan Tangerang"),
       ("jr connexion", "JR Connexion"), ("royaltrans", "Royaltrans")]


def jenis_bus(t: dict) -> str:
    teks = " ".join(t.get(x, "") for x in ("network", "operator")).lower()
    for kunci, nama in BUS:
        if kunci in teks:
            return nama
    return ""


def proses_transit(el: list[dict], tiles: Tiles) -> None:
    stasiun: list[tuple] = []
    for e in el:
        t = e.get("tags", {})
        p = pusat(e)
        if not p:
            continue
        nama = bersih(t.get("name"))
        kereta = t.get("railway") in ("station", "halt") or t.get("train") == "yes" or t.get("subway") == "yes"             or t.get("light_rail") == "yes" or "kereta api" in t.get("operator", "").lower()
        if kereta:
            m = moda_stasiun(t)
            if m and nama and t.get("disused") != "yes" and t.get("usage") not in ("freight", "industrial", "military"):
                stasiun.append((p[0], p[1], nama, m))
            continue
        if t.get("amenity") == "ferry_terminal":
            continue
        bus = jenis_bus(t)
        stasiun_bus = t.get("public_transport") == "station" or t.get("amenity") == "bus_station"
        if stasiun_bus and bus == "TransJakarta":
            tiles.titik("brt", p[0], p[1], nama or "TransJakarta BRT station", "TransJakarta")
        elif stasiun_bus:
            tiles.titik("bus", p[0], p[1], nama, "terminal" if "terminal" in nama.lower() else bus)
        else:
            tiles.titik("bus", p[0], p[1], nama, bus)
    # one point per station name and mode within 400 m
    simpan: list[tuple] = []
    for s in stasiun:
        if any(x[2].lower() == s[2].lower() and x[3] == s[3] and abs(x[0] - s[0]) < 0.004 and abs(x[1] - s[1]) < 0.004
               for x in simpan):
            continue
        simpan.append(s)
    for la, lo, nama, m in simpan:
        tiles.titik("rail", la, lo, nama, m)


def proses_kebutuhan(el: list[dict], tiles: Tiles) -> None:
    for e in el:
        t = e.get("tags", {})
        p = pusat(e)
        if not p:
            continue
        nama = bersih(t.get("name") or t.get("brand"))
        a, sh = t.get("amenity"), t.get("shop")
        if a == "marketplace":
            tiles.titik("market", p[0], p[1], nama or "Market", "")
        elif a == "hospital":
            if nama:
                tiles.titik("hosp", p[0], p[1], nama, "")
        elif a == "clinic" or t.get("healthcare") == "centre":
            jenis = "puskesmas" if "puskesmas" in nama.lower() else "clinic"
            if nama:
                tiles.titik("clinic", p[0], p[1], nama, jenis)
        elif sh == "supermarket":
            tiles.titik("super", p[0], p[1], nama or "Supermarket", bersih(t.get("brand")))
        elif sh in ("mall", "department_store"):
            if nama:
                tiles.titik("mall", p[0], p[1], nama, sh)
        elif sh == "convenience":
            tiles.titik("mini", p[0], p[1], nama or "Minimarket", bersih(t.get("brand")))
        elif a == "place_of_worship":
            agama = t.get("religion", "")
            tiles.titik("ibadah", p[0], p[1], nama, agama)


def kv(t: dict) -> str:
    angka = [int(x) for x in re.findall(r"\d+", t.get("voltage", "")) if int(x) >= 1000]
    return str(max(angka) // 1000) if angka else ""


def proses_garis(el: list[dict], tiles: Tiles) -> None:
    for e in el:
        t = e.get("tags", {})
        g = [(p["lon"], p["lat"]) for p in e.get("geometry", []) if p]
        if t.get("railway") == "rail":
            if t.get("service") in ("yard", "siding", "spur") or t.get("usage") == "industrial":
                continue
            info = "highspeed" if t.get("highspeed") == "yes" else ""
            tiles.garis("track", g, bersih(t.get("name")), info)
        elif t.get("power") == "line":
            tiles.garis("power", g, bersih(t.get("name")), kv(t))


def luas_ha(coords: list[tuple[float, float]]) -> float:
    if len(coords) < 4:
        return 0.0
    lat0 = sum(c[1] for c in coords) / len(coords)
    kx, ky = 111320 * math.cos(math.radians(lat0)), 110540
    a = 0.0
    for (x1, y1), (x2, y2) in zip(coords, coords[1:]):
        a += (x1 * kx) * (y2 * ky) - (x2 * kx) * (y1 * ky)
    return abs(a) / 2 / 10000


def proses_air(el: list[dict], tiles: Tiles) -> None:
    sungai = {"river", "canal", "stream", "ditch", "drain", "stream_pool", "oxbow", "riverbank"}
    abaikan = {"wastewater", "fish_pass", "lock", "moat"}
    for e in el:
        t = e.get("tags", {})
        w = t.get("water", "")
        if w in abaikan:
            continue
        cincin: list[list[tuple[float, float]]] = []
        if e["type"] == "way":
            cincin.append([(p["lon"], p["lat"]) for p in e.get("geometry", []) if p])
        else:
            for m in e.get("members", []):
                if m.get("type") == "way" and m.get("geometry"):
                    cincin.append([(p["lon"], p["lat"]) for p in m["geometry"] if p])
        nama = bersih(t.get("name"))
        if w in sungai:
            for c in cincin:
                tiles.garis("bank", c, nama, w)
            continue
        ha = sum(luas_ha(c) for c in cincin if len(c) > 3 and c[0] == c[-1])
        if e["type"] == "relation" and ha == 0:
            ha = 1.0      # multipolygon rings come in pieces; keep it
        if ha < 1.0:
            continue      # fish ponds and small pools
        for c in cincin:
            tiles.garis("lake", c, nama, f"{ha:.0f}")


def proses_sungai_tol(el: list[dict], tiles: Tiles) -> None:
    for e in el:
        t = e.get("tags", {})
        g = [(p["lon"], p["lat"]) for p in e.get("geometry", []) if p]
        if t.get("highway") == "motorway":
            tiles.garis("toll", g, bersih(t.get("name")), bersih(t.get("ref")), toleransi=0.00004)
        elif t.get("waterway"):
            tiles.garis("river", g, bersih(t.get("name")), t["waterway"])


# ---------------------------------------------------------------- schools

JENJANG = {"TK": "TK", "RA": "TK", "SPK TK": "TK", "SD": "SD", "MI": "SD", "SPK SD": "SD",
           "SMP": "SMP", "MTs": "SMP", "SPK SMP": "SMP", "SMA": "SMA", "MA": "SMA", "SPK SMA": "SMA", "SMK": "SMK"}


SINGKATAN = {"SD", "SDN", "SDS", "SDIT", "SDI", "SMP", "SMPN", "SMPS", "SMPIT", "SMA", "SMAN", "SMAS", "SMAIT", "SMK",
             "SMKN", "SMKS", "TK", "TKN", "TKS", "TKIT", "TKI", "MI", "MIN", "MIS", "MA", "MAN", "MAS", "RA", "IT", "PGRI",
             "SLB", "BPK", "PSKD", "KB", "PAUD", "DKI", "YPI", "YAPI", "IKIP", "BPPT", "NU", "PKBM", "YWKA", "II", "III",
             "IV", "VI", "VII", "VIII", "IX", "XI", "XII", "PIK", "BSD", "BII", "UPT", "SPK", "BBS", "YPK", "KORPRI"}
KHUSUS = {"MTS": "MTs", "MTSN": "MTsN", "MTSS": "MTsS"}


def rapikan_nama(nama: str) -> str:
    out = []
    for kata in bersih(nama).split(" "):
        inti = re.sub(r"[^A-Za-z]", "", kata).upper()
        if inti in KHUSUS:
            out.append(kata.upper().replace(inti, KHUSUS[inti]))
        elif inti in SINGKATAN:
            out.append(kata.upper())
        else:
            out.append("-".join(x[:1].upper() + x[1:].lower() for x in kata.split("-")))
    return " ".join(out)


def label_peringkat(s: dict) -> str:
    if s.get("rnas"):
        return f"UTBK 2022 rank {s['rnas']} nationally"
    if s.get("rkota"):
        return f"rank {s['rkota']} among Kota Bekasi high schools (UTBK)"
    if s.get("rdki"):
        return f"TKA SMP 2026 rank {s['rdki']} in DKI"
    if s.get("sumber") == "media":
        return "on a media list of favourite junior high schools"
    return ""


def proses_sekolah(tiles: Tiles) -> None:
    peringkat = {}
    if (SUMBER / "sekolah_peringkat.js").exists():
        teks = (SUMBER / "sekolah_peringkat.js").read_text(encoding="utf-8")
        for s in json.loads(teks[teks.index("=") + 1:].rstrip().rstrip(";").replace("NaN", "null")):
            lab = label_peringkat(s)
            if lab:
                peringkat[str(s["npsn"])] = lab
    tab = pq.read_table(SUMBER / "sekolah.parquet", columns=["nama", "npsn", "status", "jenjang", "akreditasi", "pd",
                                                  "location", "location_status"])
    df = tab.to_pandas()
    df = df[df.jenjang.isin(JENJANG.keys()) & (df.location_status != "not-mapped") & df.location.notna()]
    titik = shapely.from_wkb(df.location.values)
    df["lon"], df["lat"] = shapely.get_x(titik), shapely.get_y(titik)
    df = df[(df.lat >= S) & (df.lat < N) & (df.lon >= W) & (df.lon < E)]
    for r in df.itertuples():
        st = "N" if str(r.status).lower().startswith("neg") else "S"
        akr = r.akreditasi.strip().upper()[:1] if isinstance(r.akreditasi, str) else ""
        if akr not in ("A", "B", "C"):
            akr = ""
        pd_ = int(r.pd) if r.pd == r.pd and r.pd else 0      # NaN != NaN
        info = "|".join([JENJANG[r.jenjang], r.jenjang, st, akr, str(pd_), peringkat.get(str(r.npsn), "")])
        tiles.titik("sch", r.lat, r.lon, rapikan_nama(r.nama), info)


# ---------------------------------------------------------------- single files

def gerbang() -> list:
    """Entrances only: 'masuk...' leads toward Senayan, 'arah menjauh...' is an entrance going the other way."""
    out = []
    with open(SUMBER / "gardu_tol.csv", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            st = r["status"]
            if not (st.startswith("masuk") or st.startswith("arah menjauh")):
                continue
            arah = "S" if st.startswith("masuk") else "J"
            rute, mnt = float(r["rute_m"] or 0), float(r["mnt_ke_senayan_lancar"] or 0)
            out.append([r5(float(r["lat"])), r5(float(r["lon"])), bersih(r["nama"]) or "Toll gate", bersih(r["ruas_pertama"]),
                        arah, round(rute / 1000, 1) if arah == "S" and rute else None,
                        round(mnt, 1) if arah == "S" and mnt else None])
    return sorted(out, key=lambda g: g[2])


INARISK = "https://gis.bnpb.go.id/server/rest/services/inarisk"
SEL = 0.001          # grid cell for the hazard copies, about 110 m (the source is 100 m)
HAZARD = {"banjir": "INDEKS_BAHAYA_BANJIR", "longsor": "INDEKS_BAHAYA_TANAHLONGSOR"}


def inarisk_salinan(segar: bool) -> dict:
    """Export each InaRISK index for the whole box and store it as bytes: value x 250, 255 = no data, rows north first."""
    lebar, tinggi = round((E - W) / SEL), round((N - S) / SEL)
    info = {"sel": SEL, "barat": W, "utara": N, "lebar": lebar, "tinggi": tinggi, "file": {}}
    for kode, layer in HAZARD.items():
        tif = CACHE / "inarisk" / f"{layer}.tif"
        if segar or not tif.exists():
            tif.parent.mkdir(parents=True, exist_ok=True)
            r = requests.get(f"{INARISK}/{layer}/ImageServer/exportImage", headers=UA, timeout=300, params={
                "bbox": f"{W},{S},{E},{N}", "bboxSR": 4326, "imageSR": 4326, "size": f"{lebar},{tinggi}",
                "format": "tiff", "pixelType": "F32", "interpolation": "RSP_NearestNeighbor", "noData": -1, "f": "image"})
            r.raise_for_status()
            if "tiff" not in r.headers.get("content-type", ""):
                raise SystemExit(f"InaRISK {layer} sent {r.headers.get('content-type')}, not a TIFF")
            tif.write_bytes(r.content)
        a = np.array(Image.open(tif), dtype="float64")
        if a.shape != (tinggi, lebar):
            raise SystemExit(f"InaRISK {layer}: expected {tinggi}x{lebar}, got {a.shape}")
        sah = (a >= 1e-6) & (a <= 1)      # the rest is no data: -1, 0, denormals and huge fill values
        q = np.where(sah, np.round(a * 250), 255).astype("uint8")
        (DATA / f"inarisk_{kode}.bin").write_bytes(q.tobytes())
        info["file"][kode] = f"inarisk_{kode}.bin"
        info[f"diunduh_{kode}"] = dt.date.fromtimestamp(tif.stat().st_mtime).isoformat()
        print(f"  InaRISK {kode}: {int(sah.sum())} cells with a value")
    return info


def banjir_rt() -> dict:
    teks = (SUMBER / "banjir_rt.js").read_text(encoding="utf-8")
    fc = json.loads(teks[teks.index("=") + 1:].rstrip().rstrip(";"))
    fitur = []
    for f in fc["features"]:
        p = f["properties"]
        g = f["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        flat = [[[c for xy in ring for c in (r5(xy[1]), r5(xy[0]))] for ring in poly] for poly in polys]
        fitur.append([p["kel"], p["kec"], p["rw"], p["rt"], p["k"], p["h"], p.get("kelas") or "", flat])
    return {"tahun": [2021, 2022, 2023, 2024], "rt": fitur}


def banjir_bernama() -> dict:
    with open(SUMBER / "banjir_sumber.csv", encoding="utf-8-sig", newline="") as f:
        sumber = {r["kode"]: {"tanggal": r["tanggal"], "url": r["url"], "ket": r["keterangan"]}
                  for r in csv.DictReader(f, delimiter=";")}
    with open(SUMBER / "banjir_bernama.csv", encoding="utf-8-sig", newline="") as f:
        baris = [{"nama": r["nama"], "pola": r["pola"], "tingkat": r["tingkat"], "kecamatan": r["kecamatan"],
                  "kota": r["kota"], "kejadian": r["kejadian"], "tinggi_cm": r["tinggi_maks_cm"],
                  "sumber": r["sumber"].split()} for r in csv.DictReader(f, delimiter=";")]
    return {"perumahan": baris, "sumber": sumber}


def main() -> None:
    global SUMBER
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--segar", action="store_true", help="ask Overpass again instead of using the cache")
    ap.add_argument("--sumber", type=Path, default=SUMBER, help="folder with the input files (default: sumber/)")
    ap.add_argument("--pbf", type=Path, help="Geofabrik .osm.pbf to read instead of asking Overpass")
    ap.add_argument("--inarisk-segar", action="store_true", help="export the InaRISK grids again")
    a = ap.parse_args()
    SUMBER = a.sumber.resolve()

    tiles = Tiles()
    if a.pbf:
        print("OpenStreetMap extract", a.pbf.name)
        el = elemen_dari_pbf(a.pbf)
        ambil = lambda nama: el[nama]  # noqa: E731
    else:
        print("Overpass")
        ambil = lambda nama: overpass(nama, a.segar)  # noqa: E731
    proses_transit(ambil("transit"), tiles)
    proses_kebutuhan(ambil("kebutuhan"), tiles)
    proses_garis(ambil("garis"), tiles)
    proses_air(ambil("air"), tiles)
    proses_sungai_tol(ambil("sungai"), tiles)
    print("Schools")
    proses_sekolah(tiles)

    ukuran = tiles.tulis(DATA / "t")
    g = gerbang()
    (DATA / "gerbang.json").write_text(json.dumps(g, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (DATA / "banjir_rt.json").write_text(json.dumps(banjir_rt(), ensure_ascii=False, separators=(",", ":")),
                                         encoding="utf-8")
    (DATA / "banjir_bernama.json").write_text(json.dumps(banjir_bernama(), ensure_ascii=False, indent=1),
                                              encoding="utf-8")
    hazard = inarisk_salinan(a.inarisk_segar)
    meta = {"dibuat": dt.date.today().isoformat(), "kotak": [S, W, N, E], "tile": TILE, "inarisk": hazard,
            "jumlah": dict(sorted(tiles.n.items())), "gerbang": len(g), "tiles": len(tiles.t),
            "ada": sorted(tiles.t)}
    (DATA / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    print(json.dumps({k: v for k, v in meta.items() if k != "ada"}, indent=1))
    print(f"tiles: {len(tiles.t)} files, {ukuran / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
