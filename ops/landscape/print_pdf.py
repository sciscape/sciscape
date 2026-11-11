"""Print a Landscape issue to PDF from a local preview, with links pointing at the public site.

Usage: python3 ops/landscape/print_pdf.py http://127.0.0.1:8787/landscape/2026-11 web/public/landscape/landscape-2026-11.pdf
Needs Playwright (pip install playwright && playwright install chromium) and a running `npm run dev` preview.

A PDF printed from localhost would otherwise embed every relative link as http://127.0.0.1/..., which sends
readers to their own computer. Links are rewritten to ORIGIN before printing, and the result is checked.
"""

import re
import sys

from playwright.sync_api import sync_playwright

ORIGIN = "https://sciscape.io"
url, out = sys.argv[1], sys.argv[2]

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.goto(url, wait_until="networkidle")
    page.evaluate("document.fonts.ready")
    page.evaluate(
        """origin => {
          for (const a of document.querySelectorAll('a[href]')) {
            const href = a.getAttribute('href');
            if (href.startsWith('/') && !href.startsWith('//')) a.setAttribute('href', origin + href);
            else if (href.startsWith('#')) a.setAttribute('href', origin + location.pathname + href);
          }
        }""",
        ORIGIN,
    )
    page.pdf(path=out, format="A4", print_background=True, margin={"top": "16mm", "bottom": "16mm", "left": "14mm", "right": "14mm"})
    browser.close()

uris = re.findall(rb"/URI\s*\(([^)]*)\)", open(out, "rb").read())
bad = [u for u in uris if not u.startswith(b"https://") or re.search(rb"localhost|127\.0\.0\.1", u)]
if bad:
    sys.exit(f"{out}: {len(bad)} links are not public https URLs, e.g. {bad[0].decode(errors='replace')}")
print(f"{out}: {len(uris)} links, all public https")
