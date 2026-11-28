"""Check the self-hosted font has a real glyph for every character in the list.

For each weight/style, every character used in data/vocab.json must fall in
a subset's unicode-range AND be in that subset file's cmap; otherwise the
browser would fall back to another font mid-word.

Usage: python3 scripts/check_font_coverage.py   (needs fonttools, brotli)
"""
import json
import re
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
FONTS = ROOT / "public" / "fonts"


def ranges(spec):
    out = []
    for part in spec.split(","):
        a, _, b = part.strip()[2:].partition("-")
        out.append((int(a, 16), int(b or a, 16)))
    return out


css = (FONTS / "fonts.css").read_text()
faces = {}
for style, weight, url, rng in re.findall(
        r"font-style: (\w+);\s*font-weight: (\d+);.*?url\(/fonts/(.*?)\).*?unicode-range: (.*?);", css, re.S):
    cmap = TTFont(FONTS / url).getBestCmap()
    faces.setdefault((style, weight), []).append((url, ranges(rng), cmap))

words = json.loads((ROOT / "data" / "vocab.json").read_text())["words"]
chars = sorted({c for w in words for c in w["greek"] + w["english"]})
failed = False
for key, subsets in faces.items():
    missing = []
    for c in chars:
        cp = ord(c)
        subset = next((s for s in subsets if any(a <= cp <= b for a, b in s[1])), None)
        if subset is None or cp not in subset[2]:
            missing.append(f"U+{cp:04X} {c}")
    print(f"{key}: {len(chars)} characters, {len(missing)} missing {missing}")
    failed |= bool(missing)
sys.exit(1 if failed else 0)
