"""Smoke test the page with headless Playwright: a few known points, address search, console errors, screenshots.

    ..\\.venv\\Scripts\\python uji.py            # all cases
    ..\\.venv\\Scripts\\python uji.py sadar      # only cases whose name contains "sadar"

The live services (OSRM, Nominatim, InaRISK, Jakarta Satu, Open-Meteo, Overpass) are called for real, so a run takes a
minute or two and needs internet.
"""
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
WEB = HERE / "docs"
OUT = HERE / "uji_hasil"
OUT.mkdir(exist_ok=True)
PORT = 8806

KASUS = [
    # name, query string
    ("sadar", {"lat": -6.29459, "lon": 106.90304, "label": "Jalan Sadar I, Lubang Buaya"}),
    ("cipinang_melayu", {"lat": -6.24450, "lon": 106.90150, "label": "Cipinang Melayu"}),
    ("dekat_rel_klender", {"lat": -6.21290, "lon": 106.89930, "label": "Next to the railway near Klender"}),
    ("jatiasih", {"lat": -6.30050, "lon": 106.95800, "label": "Jatiasih, Kota Bekasi"}),
    ("cari_alamat", {"q": "jln. sadar lubang buaya"}),
]
saring = sys.argv[1] if len(sys.argv) > 1 else ""

srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", str(WEB)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
galat: list[str] = []


def tunggu_selesai(page, batas=120):
    awal = time.time()
    while time.time() - awal < batas:
        n = page.locator("#report .chip.wait").count()
        if n == 0 and page.locator("#sec-summary").count():
            return time.time() - awal
        page.wait_for_timeout(1000)
    return None


def cetak(page):
    for sec in page.locator("#report section.card").all():
        judul = sec.locator("h2").inner_text().replace("\n", " ")
        print("   ", judul)
    ringkas = page.locator("#sec-summary").inner_text()
    print("   --- summary ---")
    for baris in ringkas.splitlines()[1:]:
        if baris.strip():
            print("     ", baris)


try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ctx = b.new_context(viewport={"width": 1366, "height": 900}, locale="en-US")
        page = ctx.new_page()
        page.on("console", lambda m: galat.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: galat.append(f"pageerror: {e}"))
        for nama, q in KASUS:
            if saring and saring not in nama:
                continue
            print(f"== {nama}")
            page.goto(f"http://127.0.0.1:{PORT}/?{urlencode(q)}", wait_until="domcontentloaded")
            if "q" in q:
                page.wait_for_selector(".cands a", timeout=30000)
                print("   candidates:", [a.inner_text()[:70] for a in page.locator(".cands a").all()][:4])
                page.locator(".cands a").first.click()
            detik = tunggu_selesai(page)
            print(f"   done in {detik:.0f} s" if detik else "   still waiting after 120 s")
            page.wait_for_timeout(1500)
            cetak(page)
            page.screenshot(path=str(OUT / f"{nama}.png"))
            page.set_viewport_size({"width": 1366, "height": 3400})     # whole report without scrolling
            page.wait_for_timeout(800)
            page.screenshot(path=str(OUT / f"{nama}_panjang.png"))
            page.set_viewport_size({"width": 1366, "height": 900})
        # phone layout for the first case
        if not saring or "sadar" in saring:
            hp = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            ph = hp.new_page()
            ph.on("pageerror", lambda e: galat.append(f"pageerror (phone): {e}"))
            ph.goto(f"http://127.0.0.1:{PORT}/?{urlencode(KASUS[0][1])}", wait_until="domcontentloaded")
            tunggu_selesai(ph)
            ph.wait_for_timeout(1500)
            ph.screenshot(path=str(OUT / "hp_atas.png"))
            ph.screenshot(path=str(OUT / "hp_penuh.png"), full_page=True)
        b.close()
finally:
    srv.terminate()

print("\nconsole errors and warnings:" if galat else "\nno console errors")
for g in galat:
    print("  ", g[:200], "...", g[-260:] if len(g) > 460 else "")
