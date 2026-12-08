# House location check

Paste an address, a coordinate or a Google Maps link for a house in Jabodetabek and get one page about that spot:
how far the nearest toll entrance and train station are by road, whether the RT has a flood record, how close the
plot sits to a river, railway or high voltage line, what the DKI zoning plan says about it (is it jalur hijau?), which
schools are nearby and whether a car can reach the door.

Live page: https://hudiyaresa.github.io/house-location-check/

It is the reverse of [shortlist-housing](https://github.com/hudiyaresa/shortlist-housing). That project filters
thousands of listings against fixed rules. This one starts from a single tip ("cheap house on Jalan Sadar, Lubang
Buaya") and answers the same questions for that one point, before anyone drives there.

## Using it

- Type an address. Abbreviations from listings work (`jln.`, `gg.`, `perum.`). Street and area matches are shown
  with a dashed circle because they are approximate; drag the pin onto the house and the check runs again.
- Paste coordinates in any common form: `-6.2946, 106.9030`, `106.9030 -6.2946`, `-6,2946 106,9030` or
  `6°17'40.6"S 106°54'10.8"E`.
- Paste a Google Maps or OpenStreetMap link that has the coordinate in it. Short `maps.app.goo.gl` links can't be
  opened from a static page, so open them first and copy the pin's coordinates.
- At the house, press "Use my location".
- Every result has its own link (`?lat=...&lon=...`), and "Copy summary" puts a plain text version on the clipboard
  for a chat message.

## What it checks

| Section | How |
|---|---|
| Zoning | DKI only: the RDTR 2022 sub-zone at the point (R-1, K-3, RTH-8 and so on) and the building rules (KDB, KLB, KDH), asked live from Jakarta Satu. Outside Jakarta it links to GISTARU and BHUMI from ATR/BPN. |
| Flood and terrain | BNPB InaRISK flood and landslide index (from a bundled copy, replaced by the live value when the service answers), the BPBD DKI flood record of the RT for 2021 to 2024, ground height against the area 300 m and 800 m around it, height above the nearest river, and housing estates that were reported flooded in the news. |
| Setbacks | Distance to rivers and river banks, lakes and situ, railways, high voltage lines and toll roads, with the setback rules from Permen PUPR 28/2015, UU 23/2007 and Permen ESDM 13/2021 as a guide. |
| Road access | Nearest car road and footpath from OSRM, plus the street type and width from OpenStreetMap when it is mapped. |
| Toll access | Road time to the nearest entrance, and to the nearest entrance that leads to Senayan without leaving the toll network. Morning time is free-flow time times 2.4, a factor measured on 12 Google Maps routes at 06:30. |
| Public transport | KRL, MRT, LRT and Whoosh stations, TransJakarta BRT stations and other bus stops, with walking distance. |
| Daily needs | Traditional markets, supermarkets, minimarkets within 500 m, malls, hospitals, clinics and puskesmas, places of worship. |
| Schools | TK to SMA and SMK within 3 km: public or private, accreditation, students, rank labels where known, straight-line distance (used for zonasi in West Java) and road distance. |
| Commute | Car time to destinations you add (kept in your browser), and Google Maps links set to a Monday 06:30 departure. |

## How it works

The site is plain HTML and JavaScript with Leaflet, served by GitHub Pages. There is no server of its own.

Data that changes slowly is bundled in `docs/data/`: points and lines from OpenStreetMap, the toll entrances, schools
and the DKI flood record, cut into 0.05 degree tiles. A check loads the nine tiles around the point (a few hundred
KB) and measures distances in the browser. The InaRISK flood and landslide indexes are bundled too, as one byte per
0.001 degree cell (665 KB each), because the live service is often slow or out of reach.

The rest is asked live from public services that allow calls from a web page: Nominatim and Photon for addresses,
OSRM for car and walking routes, BNPB InaRISK for hazard indexes, Open-Meteo for ground height, Overpass for the
street next to the point and Jakarta Satu for zoning. Calls to OSRM and Nominatim are spaced one second apart, as
their usage policies ask.

Jakarta Satu's zoning service fails when some fields are asked together, so the page asks for each group of fields
separately and builds the answer from what comes back.

```
docs/
  index.html, style.css, app.js
  js/geo.js        distances, point in polygon, WGS84 to UTM 48S
  js/input.js      reading coordinates and map links
  js/services.js   calls to the public services
  js/zones.js      RDTR sub-zone codes
  data/            tiles, toll entrances, DKI flood record (built by bangun_data.py)
bangun_data.py     builds docs/data from Overpass and the files in sumber/
uji.py             headless browser test on a few known points
```

## Rebuilding the data

```
python bangun_data.py --pbf java-latest.osm.pbf   # read a Geofabrik extract with DuckDB
python bangun_data.py                             # or ask Overpass, reusing answers cached in cache/
python bangun_data.py --segar                     # ask Overpass again
```

The Geofabrik extract for Java (about 900 MB) is read with DuckDB's `ST_ReadOSM` in about two minutes and does not
depend on a public server. The Overpass path asks cell by cell, because one query for all of Jabodetabek times out.
Both give the same elements. The script also reads these files from `sumber/`:

- `gardu_tol.csv`: the 401 toll booths in OpenStreetMap, each routed to Senayan and labelled as an entrance toward
  Senayan, an entrance going the other way, an exit or a mainline plaza. It comes from the shortlist-housing pipeline.
- `sekolah.parquet`: the school list from [datawan-labs/schools](https://github.com/datawan-labs/schools).
- `sekolah_peringkat.js` (optional): rank labels from the
  [nearby-school-listings](https://github.com/hudiyaresa/nearby-school-listings) map.
- `banjir_rt.js`: the BPBD DKI flood history per RT, 2021 to 2024, from Jakarta Satu.
- `banjir_bernama.csv` and `banjir_sumber.csv`: estates reported flooded, with links to the articles.

Python 3.11 with `requests`, `shapely`, `pyarrow` and `duckdb`. The test needs `playwright`.

## Limits

- This narrows down which houses are worth a visit. It is not a survey. Before paying a deposit, check the certificate
  and the zoning letter (KRK or PKKPR) at the land office or the local government.
- OpenStreetMap is good on main roads, stations and rivers, and thin on gang widths, small clinics and angkot routes.
- Zoning is automatic only inside DKI Jakarta. Zone edges follow the plan map, so a pin near an edge can land in the
  neighbouring zone; the map has a zoning layer to see the edges. The Jakarta Satu zoning service goes down from time
  to time, and the page says so when it does.
- BNPB InaRISK sits behind Cloudflare, which turns away headless browsers, so `uji.py` only sees the bundled copy.
  In a normal browser the live service answers. The copy can be a little off near cell edges, since the 100 m source
  grid was resampled to 0.001 degree.
- InaRISK is a national 100 m model of exposure. It does not say whether a given house flooded.
- Ground height comes from a 90 m surface model. Use it to compare with the surroundings, not as a level.
- Travel times are free-flow estimates. The Google Maps links give real traffic.

## Credits and licences

Map data © OpenStreetMap contributors, available under the Open Database License; the tiles in `docs/data/t/` are a
derived database under the same licence. Imagery © Esri. Hazard index: BNPB InaRISK. Flood record and zoning: Pemprov
DKI Jakarta through Jakarta Satu. Schools: Kemendikdasmen and Kemenag via datawan-labs/schools (MIT). Routing: OSRM
and FOSSGIS. Elevation: Open-Meteo (CC BY 4.0) with Copernicus DEM.
