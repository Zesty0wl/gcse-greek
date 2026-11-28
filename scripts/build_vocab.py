"""Build the vocabulary data from the OCR Defined Vocabulary List.

Source: source/gcse_class_greek_dvl_rvl_v1.5.xlsx
        "Defined Vocabulary List: For Assessment between 2018 and 2027"
        (v1.4 in the same folder is the new list for first assessment 2028.)

Outputs:
  data/vocab.json               canonical cleaned list
  migrations/0002_seed_words.sql seed for the D1 database
  data/VALIDATION.md            what was changed and what was checked

The build fails if any Greek word breaks the accent/breathing rules and is
not in the reviewed allow-list below.

Usage: python3 scripts/build_vocab.py   (needs openpyxl)
"""
import json
import re
import sys
import unicodedata as ud
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).parent))
import greek_check as g  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "source" / "gcse_class_greek_dvl_rvl_v1.5.xlsx"
EXPECTED_TITLE = "Defined Vocabulary List: For Assessment between 2018 and 2027"

# Errors in the source spreadsheet, each checked by hand against the
# declension/conjugation (and against the other forms in the same row).
# Keyed on the source row so a changed spreadsheet cannot be silently patched.
CORRECTIONS = {
    47: ("greek", "ἄρχή, ἀρχῆς, ἡ", "ἀρχή, ἀρχῆς, ἡ",
         "ἄρχή had two accents and a wrong one on alpha; noun is ἀρχή"),
    55: ("greek", "αὐτος, αὐτή, αὐτό", "αὐτός, αὐτή, αὐτό",
         "αὐτος was missing its accent"),
    144: ("greek", "ἔπί + acc", "ἐπί + acc",
          "ἔπί had two accents; preposition is ἐπί"),
    152: ("greek", "ἐσπέρα, ἑσπέρας, ἡ", "ἑσπέρα, ἑσπέρας, ἡ",
          "nominative had smooth breathing; ἑσπέρα takes rough (as the genitive shows)"),
    367: ("greek", "τίμη, τιμῆς, ἡ", "τιμή, τιμῆς, ἡ",
          "τίμη had the accent on the wrong syllable; noun is τιμή"),
}
# Row 161's Greek column holds "ἔφη (cf. φήμι)"; φημί is the correct accent.
GREEK_FIXES = {
    161: ("ἔφη (cf. φήμι)", "ἔφη (cf. φημί)", "φήμι had the accent on the wrong syllable; verb is φημί"),
}
# Formatting tidy-ups (no change to any Greek spelling).
FORMAT_FIXES = {
    "ἐγώ ἐμοῦ": "ἐγώ, ἐμοῦ",
    "εἰδώς, εἰδυῖα, εἰδός, (cf. οἶδα)": "εἰδώς, εἰδυῖα, εἰδός (cf. οἶδα)",
}

# Words the rule checker flags that are correct Greek, with the reason.
ALLOWED = {
    "καίπερ": "enclitic -περ compound keeps the acute",
    "μήτε": "enclitic -τε compound keeps the acute",
    "οὔτε": "enclitic -τε compound keeps the acute",
    "ὥστε": "enclitic -τε compound keeps the acute",
    "ἥδε": "enclitic -δε compound keeps the acute",
    "πόλεως": "Attic genitive in -εως keeps the antepenult acute",
    "μοι": "enclitic pronoun",
    "ν": "movable nu in ἔξεστι(ν)",
    "ς": "optional sigma in οὕτω(ς)",
}

# Entries whose part of speech the simple rules below get wrong, keyed on
# the full Greek text (or on the headword for pronouns).
POS_OVERRIDES = {
    "εἰς τοσοῦτον": "other", "ποῖ;": "other", "οὐ, οὐκ, οὐχ": "other",
    "ἐκ or ἐξ + gen": "preposition", "ὁ, ἡ, τό": "pronoun",
}
PRONOUNS = {"αὐτός", "ὁ", "αὐτόν", "ἑαυτόν", "ἐγώ", "ἡμεῖς", "ὑμεῖς", "σύ", "ὅδε",
            "οὗτος", "ἐκεῖνος", "ὅς", "τις", "τίς", "μηδείς", "οὐδείς"}

ARTICLE = re.compile(r",\s*(ὁ|ἡ|τό|οἱ|αἱ|τά)(\s+and\s+ἡ)?$")
CASE_NOTE = re.compile(r"\s*\+\s*(acc|gen|dat)\b")


def part_of_speech(greek: str, english: str) -> str:
    if greek in POS_OVERRIDES:
        return POS_OVERRIDES[greek]
    if first_word(greek) in PRONOUNS:
        return "pronoun"
    base = re.sub(r"\(.*?\)", "", greek).strip()
    base = re.sub(r"\+.*$", "", base).strip().rstrip(";").strip()
    eng = english.lower()
    if ARTICLE.search(base):
        return "noun"
    if re.match(r"^(i |\(i\) |it |he/she |to |knowing|going)", eng):
        return "verb"
    forms = [f for f in base.split(",") if f.strip()]
    if len(forms) >= 2 and not any("…" in f for f in forms):
        return "adjective"
    if CASE_NOTE.search(greek) and len(g.words(base)) == 1:
        return "preposition"
    return "other"


def first_word(greek: str) -> str:
    base = greek.lstrip("(… ").strip()
    ws = g.words(base)
    return ws[0] if ws else base


def headword(greek: str) -> str:
    """Short label: the first form or phrase, without grammar notes.

    'ἄγω, ἄξω, ...' -> 'ἄγω';  'διὰ τί;' -> 'διὰ τί;';  'ὁ αὐτός, ...' -> 'ὁ αὐτός'.
    """
    first = greek.split(",")[0]
    first = re.sub(r"\(cf\..*?\)|\(with .*?\)|\(imperfect.*?\)|\(middle\)|\(acc/gen.*?\)", "", first)
    first = re.sub(r"\s*\+.*$", "", first)
    first = first.replace("(", "").replace(")", "") if first.startswith("(") else first
    return " ".join(first.split())


def letter_key(greek: str) -> str:
    """Accent-free text used for alphabetical grouping; skips a leading article."""
    words = g.words(greek)
    articles = ("ὁ", "ἡ", "τό", "τὸ")
    if len(words) > 1 and words[0] in articles and words[1] not in articles:
        words = words[1:]
    return g.strip_diacritics(words[0]) if words else ""


def sql(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def main():
    wb = openpyxl.load_workbook(SOURCE)
    ws = wb.worksheets[0]
    title = ws.cell(row=2, column=1).value
    if title != EXPECTED_TITLE:
        sys.exit(f"Unexpected list title: {title!r}")

    entries, changes, problems = [], [], []
    for row, cells in enumerate(ws.iter_rows(min_row=1, values_only=True), 1):
        if row < 7 or not cells[0]:
            continue
        raw_greek, raw_english = str(cells[0]), str(cells[1] or "")
        greek, english = g.clean(raw_greek), " ".join(raw_english.split())
        english = english.replace(" ;", ";")

        if row in CORRECTIONS:
            field, before, after, reason = CORRECTIONS[row]
            if field == "greek":
                if greek != before:
                    sys.exit(f"Row {row}: expected {before!r}, found {greek!r}")
                greek = after
                changes.append((row, before, after, reason))
        if row in GREEK_FIXES:
            before, after, reason = GREEK_FIXES[row]
            if greek != before:
                sys.exit(f"Row {row}: expected {before!r}, found {greek!r}")
            greek = after
            changes.append((row, before, after, reason))
        if greek in FORMAT_FIXES:
            changes.append((row, greek, FORMAT_FIXES[greek], "punctuation tidy-up"))
            greek = FORMAT_FIXES[greek]
        if g.clean(raw_greek) != ud.normalize("NFC", raw_greek).strip() and row not in CORRECTIONS:
            cleaned = g.clean(raw_greek)
            if any(c in raw_greek for c in "А᾿῾῞ᾰ"):
                changes.append((row, raw_greek.strip(), cleaned,
                                "encoding repair (lookalike/detached character)"))

        for text in (greek, english):
            for w in g.words(text):
                issues = g.check_word(w)
                if issues and w not in ALLOWED:
                    problems.append(f"row {row}: {w} {issues} in {text!r}")
            for ch in text:
                if ch in g.LOOKALIKES:
                    problems.append(f"row {row}: lookalike {g.LOOKALIKES[ch]} in {text!r}")
                if ud.combining(ch):
                    problems.append(f"row {row}: stray combining mark in {text!r}")

        entries.append({
            "id": len(entries) + 1,
            "greek": greek,
            "headword": headword(greek),
            "english": english,
            "pos": part_of_speech(greek, english),
            "sort_key": letter_key(greek),
            "letter": letter_key(greek)[:1],
            "source_row": row,
        })

    if problems:
        print("\n".join(problems))
        sys.exit(f"{len(problems)} unreviewed problem(s); fix or add to ALLOWED")

    greeks = [e["greek"] for e in entries]
    dupes = {x for x in greeks if greeks.count(x) > 1}
    if dupes:
        sys.exit(f"Duplicate Greek entries: {dupes}")

    (ROOT / "data").mkdir(exist_ok=True)
    (ROOT / "data" / "vocab.json").write_text(
        json.dumps({"list": EXPECTED_TITLE, "source": SOURCE.name, "words": entries},
                   ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    (ROOT / "migrations").mkdir(exist_ok=True)
    lines = ["-- Generated by scripts/build_vocab.py from " + SOURCE.name + ". Do not edit.",
             # Ids from 100000 up are words teachers added themselves; never touch those.
             "DELETE FROM words WHERE id > %d AND id < 100000;" % len(entries)]
    for e in entries:
        lines.append(
            "INSERT INTO words (id, greek, headword, english, pos, sort_key, letter) VALUES "
            f"({e['id']}, {sql(e['greek'])}, {sql(e['headword'])}, {sql(e['english'])}, "
            f"{sql(e['pos'])}, {sql(e['sort_key'])}, {sql(e['letter'])}) "
            "ON CONFLICT(id) DO UPDATE SET greek=excluded.greek, headword=excluded.headword, "
            "english=excluded.english, pos=excluded.pos, sort_key=excluded.sort_key, "
            "letter=excluded.letter;")
    (ROOT / "migrations" / "0002_seed_words.sql").write_text("\n".join(lines) + "\n", encoding="utf-8")

    counts = {}
    for e in entries:
        counts[e["pos"]] = counts.get(e["pos"], 0) + 1
    report = [
        "# Vocabulary validation report", "",
        f"Source: `{SOURCE.name}` — *{EXPECTED_TITLE}*.", "",
        f"{len(entries)} entries: " + ", ".join(f"{v} {k}" for k, v in sorted(counts.items())) + ".", "",
        "## Corrections applied to the source", "",
        "| Row | Source | Corrected | Reason |", "|---|---|---|---|",
    ]
    for row, before, after, reason in changes:
        report.append(f"| {row} | {before} | {after} | {reason} |")
    report += [
        "", "## Checks run on every Greek word", "",
        "- Unicode NFC; no combining marks left over, so each letter is one precomposed character.",
        "- No Cyrillic/Latin lookalike letters; breathings attached to their capitals.",
        "- Exactly one accent per word (except proclitics/enclitics).",
        "- Breathing present on initial vowels/rho and nowhere else.",
        "- Accent position and type against the rules of recessive/persistent accent.",
        "- Every form looked up on Wiktionary (lemma pages and their inflection tables); "
        "unmatched forms reviewed by hand (`scripts/verify_wiktionary.py`).", "",
        "## Rule exceptions accepted", "",
    ]
    report += [f"- {w}: {why}" for w, why in ALLOWED.items()]
    (ROOT / "data" / "VALIDATION.md").write_text("\n".join(report) + "\n", encoding="utf-8")
    print(f"OK: {len(entries)} entries, {len(changes)} changes; {counts}")


if __name__ == "__main__":
    main()
