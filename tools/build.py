#!/usr/bin/env python3
"""Assemble index.html (one file, nothing to install) from the pieces in src/.

  python3 tools/build.py
"""
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src = root / "src"
page = (src / "page.html").read_text()
parts = {
    "/*STYLE*/": (src / "style.css").read_text().strip(),
    "/*CORE*/": (src / "core.js").read_text().strip(),
    "/*APP*/": (src / "app.js").read_text().strip(),
    "/*WORDS*/": (src / "words.txt").read_text().strip(),
}
for marker, text in parts.items():
    if page.count(marker) != 1:
        raise SystemExit(f"page.html must contain {marker} exactly once")
    if "</script" in text.lower() and marker != "/*STYLE*/":
        raise SystemExit(f"{marker} contains </script>, which would break the page")
    page = page.replace(marker, text)
out = root / "index.html"
out.write_text(page)
print(f"wrote {out.relative_to(root)} ({out.stat().st_size / 1024:.0f} KB)")
