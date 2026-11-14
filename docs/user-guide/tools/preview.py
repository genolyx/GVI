"""Render each slide of build/guide.html to build/preview/NN.png for checking."""
from pathlib import Path

from playwright.sync_api import sync_playwright

BUILD = Path(__file__).resolve().parents[1] / "build"
OUT = BUILD / "preview"

OUT.mkdir(parents=True, exist_ok=True)
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.goto((BUILD / "guide.html").as_uri())
    page.wait_for_load_state("networkidle")
    for index, slide in enumerate(page.locator("section.slide").all(), start=1):
        slide.screenshot(path=str(OUT / f"{index:02d}.png"))
    browser.close()
print("ok")
