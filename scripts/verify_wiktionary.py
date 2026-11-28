"""Cross-check every Greek form in data/vocab.json against Wiktionary.

A form passes if it has its own Ancient Greek page, or if it appears in the
inflection tables on its headword's page. Anything left over is printed for
review by hand. Needs network access; not part of the normal build.

Usage: python3 scripts/verify_wiktionary.py
"""
import html
import json
import re
import sys
import time
import unicodedata as ud
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import greek_check as g  # noqa: E402

API = "https://en.wiktionary.org/w/api.php?"
HEADERS = {"User-Agent": "gcse-greek-vocab-check/1.0"}
# Forms reviewed by hand that Wiktionary does not list (see data/VALIDATION.md).
REVIEWED = {"ἀποκρινοῦμαι", "ἀπεκρινάμην", "τὸ", "δι", "ἔνοικος", "ἐνοίκου",
            "ηὑρέθην", "κρύπτομαι", "ἐρρήθην", "ὀργίζομαι", "ὀργιοῦμαι",
            "ὠργίσθην", "ἐπιθόμην", "πειράσομαι", "πορεύσομαι", "πόσα",
            "φανοῦμαι", "ἐφάνην"}


def api(params):
    req = urllib.request.Request(API + urllib.parse.urlencode({"format": "json", **params}),
                                 headers=HEADERS)
    for attempt in range(6):
        try:
            return json.load(urllib.request.urlopen(req))
        except urllib.error.HTTPError as e:
            if e.code != 429 or attempt == 5:
                raise
            time.sleep(int(e.headers.get("Retry-After") or 0) or 5 * 2 ** attempt)


def has_grc_page(words):
    found = {}
    for k in range(0, len(words), 50):
        batch = words[k:k + 50]
        d = api({"action": "query", "prop": "categories", "redirects": "1", "cllimit": "max",
                 "clcategories": "Category:Ancient Greek lemmas|Category:Ancient Greek non-lemma forms",
                 "titles": "|".join(batch)})["query"]
        norm = {n["from"]: n["to"] for n in d.get("normalized", [])}
        redir = {n["from"]: n["to"] for n in d.get("redirects", [])}
        pages = {p["title"]: p for p in d["pages"].values()}
        for w in batch:
            t = redir.get(norm.get(w, w), norm.get(w, w))
            found[w] = bool(pages.get(t, {}).get("categories"))
        time.sleep(0.5)
    return found


def page_text(title):
    try:
        t = api({"action": "parse", "page": title, "prop": "text", "redirects": "1"})["parse"]["text"]["*"]
    except Exception:
        return ""
    t = html.unescape(re.sub(r"<[^>]+>", " ", t))
    t = ud.normalize("NFD", t).replace("̄", "").replace("̆", "")
    return ud.normalize("NFC", t)


def main():
    entries = json.loads((Path(__file__).parent.parent / "data" / "vocab.json").read_text())["words"]
    forms = {}
    for e in entries:
        for text in (e["greek"], e["english"]):
            for w in g.words(text):
                if len(w) > 1:
                    forms.setdefault(w, e)
    found = has_grc_page(sorted(forms))
    unresolved = []
    cache = {}
    for w, e in sorted(forms.items()):
        if found[w] or w in REVIEWED:
            continue
        head = g.words(e["greek"])[0]
        if head not in cache:
            cache[head] = page_text(head)
            time.sleep(0.3)
        if not re.search(r"(?<!\w)" + re.escape(w) + r"(?!\w)", cache[head]):
            unresolved.append((w, e["greek"]))
    print(f"{len(forms)} forms checked; {len(unresolved)} unresolved")
    for w, greek in unresolved:
        print(f"  {w}  in  {greek}")
    sys.exit(1 if unresolved else 0)


if __name__ == "__main__":
    main()
