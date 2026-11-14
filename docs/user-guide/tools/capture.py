"""Capture GVC screens for the user guide from the dev server.

    PLAYWRIGHT_BROWSERS_PATH=... /tmp/gvi-docs-venv/bin/python docs/user-guide/tools/capture.py [name ...]

Logs in through the dev-only login route, selects the Genolyx organization and
the light theme, and writes 1440x900 PNGs to docs/user-guide/screens. Nothing
is submitted: forms are filled for the picture only.
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

BASE = "http://127.0.0.1:3012"
OUT = Path(__file__).resolve().parents[1] / "screens"
ORG_ID = 1
VIEW = {"width": 1440, "height": 900}


def settle(page: Page, ms: int = 1500) -> None:
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(ms)


def scroll_to_text(page: Page, text: str, offset: int = 90) -> None:
    page.evaluate(
        """([text, offset]) => {
          const nodes = [...document.querySelectorAll('h1,h2,h3,h4,div,span,p,label,button')];
          const hit = nodes.find(n => n.childElementCount === 0 && n.textContent.trim() === text)
            || nodes.find(n => n.textContent.trim().startsWith(text) && n.childElementCount < 3);
          if (!hit) return false;
          const main = document.querySelector('main') || document.scrollingElement;
          const top = hit.getBoundingClientRect().top;
          window.scrollBy(0, top - offset);
          let el = hit.parentElement;
          while (el) {
            if (el.scrollHeight > el.clientHeight + 4 && getComputedStyle(el).overflowY !== 'visible') {
              el.scrollTop += hit.getBoundingClientRect().top - offset;
              break;
            }
            el = el.parentElement;
          }
          return true;
        }""",
        [text, offset],
    )
    page.wait_for_timeout(500)


def shot(page: Page, name: str, full: bool = False) -> None:
    path = OUT / f"{name}.png"
    page.screenshot(path=str(path), full_page=full)
    print("saved", path.name, flush=True)


def go(page: Page, path: str, ms: int = 1500) -> None:
    page.goto(f"{BASE}{path}")
    settle(page, ms)


def fill_new_case(page: Page) -> None:
    project = page.locator("select").first
    options = project.locator("option").all_text_contents()
    if len(options) > 1:
        project.select_option(index=1)
    inputs = page.locator("input:not([type=file]):not([type=checkbox])")
    inputs.nth(0).fill("DEMO-2026-0001")
    inputs.nth(1).fill("Demo patient")
    build = page.locator("select").nth(2)
    build.select_option("GRCh38")
    page.locator("textarea").first.fill("Developmental delay with seizures; rule out monogenic epilepsy.")
    page.wait_for_timeout(400)
    to_top(page)


def to_top(page: Page) -> None:
    page.evaluate(
        """() => {
          document.activeElement && document.activeElement.blur();
          window.scrollTo(0, 0);
          document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0; });
        }"""
    )
    page.wait_for_timeout(400)


def pick_filter_type(page: Page, label: str) -> None:
    select = page.locator("select", has=page.locator("option", has_text=label)).first
    select.select_option(label=label)
    page.wait_for_timeout(500)


def type_hpo(page: Page, text: str) -> None:
    field = page.get_by_placeholder("Start typing a phenotype")
    field.click()
    field.type(text, delay=60)
    page.wait_for_timeout(2500)


def click_text(page: Page, text: str, ms: int = 1500) -> None:
    page.get_by_text(text, exact=True).first.click()
    page.wait_for_timeout(ms)


SCREENS = {
    "01-dashboard": lambda p: (go(p, "/"), shot(p, "01-dashboard")),
    "02-cases": lambda p: (go(p, "/cases"), shot(p, "02-cases")),
    "03-newcase-1": lambda p: (go(p, "/cases/new"), fill_new_case(p), shot(p, "03-newcase-1")),
    "04-newcase-hpo": lambda p: (
        go(p, "/cases/new"),
        fill_new_case(p),
        scroll_to_text(p, "HPO terms"),
        shot(p, "04-newcase-hpo"),
    ),
    "05-newcase-vcf": lambda p: (
        go(p, "/cases/new"),
        fill_new_case(p),
        scroll_to_text(p, "2. VCF and filters"),
        shot(p, "05-newcase-vcf"),
    ),
    "06-newcase-submit": lambda p: (
        go(p, "/cases/new"),
        fill_new_case(p),
        scroll_to_text(p, "3. Consent & submit"),
        shot(p, "06-newcase-submit"),
    ),
    "07-case-detail": lambda p: (go(p, "/cases/63", 2500), shot(p, "07-case-detail")),
    "08-case-detail-full": lambda p: (go(p, "/cases/63", 2500), shot(p, "08-case-detail-full", full=True)),
    "09-case-workbench": lambda p: (go(p, "/workbench/63", 3000), shot(p, "09-case-workbench")),
    "10-case-batch": lambda p: (go(p, "/workbench/batches/12", 2500), shot(p, "10-case-batch")),
    "11-workbench-landing": lambda p: (go(p, "/workbench"), shot(p, "11-workbench-landing")),
    "12-germline-workbench": lambda p: (go(p, "/workbench/germline", 2500), shot(p, "12-germline-workbench")),
    "13-single-form": lambda p: (
        go(p, "/workbench/germline", 2500),
        p.locator("#wb-gene").fill("NKX2-1"),
        p.locator("#wb-cdot").fill("c.722A>T"),
        p.locator("#wb-tx").fill("NM_001079668.3"),
        p.wait_for_timeout(2500),
        shot(p, "13-single-form"),
    ),
    "14-single-batch": lambda p: (go(p, "/workbench/batches/7", 2500), shot(p, "14-single-batch")),
    "15-review": lambda p: (go(p, "/workbench/batches/7/review/2349", 4000), shot(p, "15-review")),
    "16-review-full": lambda p: (go(p, "/workbench/batches/7/review/2349", 4000), shot(p, "16-review-full", full=True)),
    "17-panels": lambda p: (go(p, "/panels"), shot(p, "17-panels")),
    "18-reports": lambda p: (go(p, "/reports"), shot(p, "18-reports")),
    "19-organization": lambda p: (go(p, "/organization"), shot(p, "19-organization")),
    "20-batch-5": lambda p: (go(p, "/workbench/batches/5", 2500), shot(p, "20-batch-5")),
    "21-project-dialog": lambda p: (
        go(p, "/"),
        p.get_by_role("button", name="Project", exact=True).click(),
        p.wait_for_timeout(600),
        p.get_by_role("dialog").locator("input").first.fill("Rare disease 2026"),
        p.wait_for_timeout(400),
        shot(p, "21-project-dialog"),
    ),
    "22-org-switcher": lambda p: (
        go(p, "/"),
        p.get_by_role("button", name="Genolyx Super Administrator").click(),
        p.wait_for_timeout(800),
        shot(p, "22-org-switcher"),
    ),
    "23-hpo-suggest": lambda p: (
        go(p, "/cases/new"),
        fill_new_case(p),
        scroll_to_text(p, "Clinical indication", 160),
        type_hpo(p, "seizure"),
        shot(p, "23-hpo-suggest"),
    ),
    "24-filter-type": lambda p: (
        go(p, "/cases/new"),
        fill_new_case(p),
        pick_filter_type(p, "Rare disease"),
        scroll_to_text(p, "2. VCF and filters"),
        shot(p, "24-filter-type"),
    ),
    "25-case-timeline": lambda p: (
        go(p, "/cases/63", 2500),
        scroll_to_text(p, "Analysis timeline"),
        shot(p, "25-case-timeline"),
    ),
    "26-case-variant-detail": lambda p: (
        go(p, "/workbench/63", 3000),
        p.locator("td", has_text="TMEM67").first.click(),
        p.wait_for_timeout(3000),
        shot(p, "26-case-variant-detail"),
        shot(p, "26b-case-variant-detail-full", full=True),
    ),
    "30-case-review": lambda p: (
        go(p, "/workbench/batches/12", 2500),
        p.get_by_role("button", name="Review batch").click(),
        p.wait_for_timeout(4500),
        shot(p, "30-case-review"),
    ),
    "31-case-batch-entries": lambda p: (
        go(p, "/workbench/batches/12", 2500),
        scroll_to_text(p, "Entries", 120),
        shot(p, "31-case-batch-entries"),
    ),
    "32-case-review-tab": lambda p: (
        go(p, "/workbench/63", 3000),
        p.get_by_role("tab", name="Review Case").click(),
        p.wait_for_timeout(2500),
        shot(p, "32-case-review-tab"),
    ),
    "27-review-bottom": lambda p: (
        go(p, "/workbench/batches/7/review/2349", 4000),
        scroll_to_text(p, "Institutional classification", 300),
        shot(p, "27-review-bottom"),
    ),
    "28-review-evidence": lambda p: (
        go(p, "/workbench/batches/7/review/2349", 4000),
        scroll_to_text(p, "In silico splicing"),
        shot(p, "28-review-evidence"),
    ),
    "29-germline-entries": lambda p: (
        go(p, "/workbench/germline", 2500),
        p.get_by_role("button", name="Fit", exact=True).click(),
        p.wait_for_timeout(800),
        scroll_to_text(p, "All entries", 120),
        shot(p, "29-germline-entries"),
    ),
}


def main(names: list[str]) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    wanted = names or list(SCREENS)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        context = browser.new_context(viewport=VIEW, device_scale_factor=2, locale="en-US")
        page = context.new_page()
        response = context.request.post(
            f"{BASE}/api/dev/login",
            data={"openId": "dev_admin@localhost", "name": "Admin", "email": "admin@localhost"},
        )
        if not response.ok:
            raise SystemExit(f"dev login failed: {response.status}")
        page.goto(BASE)
        page.evaluate(
            """(org) => {
              localStorage.setItem('gvi-active-organization', String(org));
              localStorage.setItem('gvi-theme', 'light');
            }""",
            ORG_ID,
        )
        for name in wanted:
            try:
                SCREENS[name](page)
            except Exception as exc:  # noqa: BLE001
                print("failed", name, exc, flush=True)
        browser.close()


if __name__ == "__main__":
    main(sys.argv[1:])
