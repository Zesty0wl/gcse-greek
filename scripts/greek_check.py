"""Polytonic Greek normalisation and rule-based checks.

Used by build_vocab.py to catch transcription errors in the source list:
lookalike characters, detached breathings, and accents that break the
standard rules of Greek accentuation.
"""
import re
import unicodedata as ud

PSILI, DASIA = "̓", "̔"
ACUTE, GRAVE, CIRC = "́", "̀", "͂"
IOTA_SUB, DIAERESIS = "ͅ", "̈"
ACCENTS = {ACUTE, GRAVE, CIRC}
VOWELS = set("αεηιουω")
DIPHTHONGS = {"αι", "ει", "οι", "υι", "αυ", "ευ", "ηυ", "ου"}

# Words that are legitimately written without an accent (proclitics,
# enclitics, elided forms).
UNACCENTED = {"ὁ", "ἡ", "οἱ", "αἱ", "εἰ", "εἰς", "ἐν", "ἐκ", "ἐξ", "οὐ", "οὐκ",
              "οὐχ", "ὡς", "τις", "τι", "γε", "τε", "δι", "τ"}

GREEK_WORD = re.compile(r"[Ͱ-Ͽἀ-῿]+")

# Characters that must never appear in the Greek text once cleaned.
LOOKALIKES = {
    "А": "CYRILLIC A", "а": "cyrillic a", "О": "CYRILLIC O",
    "о": "cyrillic o", "Е": "CYRILLIC E", "е": "cyrillic e",
    "р": "cyrillic er", "х": "cyrillic ha",
}


def clean(text: str) -> str:
    """Repair known encoding faults and return NFC text."""
    s = text.replace(" ", " ")
    # Cyrillic capitals typed in place of Greek ones.
    s = s.replace("А", "Α").replace("Е", "Ε").replace("О", "Ο")
    # Spacing breathings/accents written before a capital -> combining marks.
    spacing = {
        "᾿": PSILI, "῾": DASIA, "῎": PSILI + ACUTE,
        "῞": DASIA + ACUTE, "῍": PSILI + GRAVE, "῝": DASIA + GRAVE,
        "῏": PSILI + CIRC, "῟": DASIA + CIRC,
    }
    def attach(m):
        return m.group(2) + spacing[m.group(1)]
    s = re.sub(r"([᾿῾῎῞῍῝῏῟])([Α-Ω])", attach, s)
    # Any remaining spacing psili is an elision mark: use the apostrophe.
    s = s.replace("᾿", "’").replace("ʼ", "’")
    # Vowel-length marks are not used in the list.
    s = ud.normalize("NFD", s).replace("̆", "").replace("̄", "")
    s = ud.normalize("NFC", s)
    s = re.sub(r"[ \t]+", " ", s).strip()
    s = s.replace(" ,", ",")
    return s


def _letters(word):
    """Split a word into (base_letter, set_of_marks) using NFD."""
    out = []
    for ch in ud.normalize("NFD", word):
        if ud.combining(ch):
            if out:
                out[-1][1].add(ch)
        else:
            out.append((ch.lower(), set()))
    return out


def _syllables(letters):
    """Group letter indices into vowel nuclei (right-to-left order preserved)."""
    nuclei, i = [], 0
    while i < len(letters):
        b, m = letters[i]
        if b in VOWELS:
            if (i + 1 < len(letters) and letters[i + 1][0] in VOWELS
                    and b + letters[i + 1][0] in DIPHTHONGS
                    and DIAERESIS not in letters[i + 1][1]
                    and not (m & ACCENTS) and IOTA_SUB not in m):
                nuclei.append([i, i + 1])
                i += 2
                continue
            nuclei.append([i])
        i += 1
    return nuclei


def _length(letters, nucleus, final):
    """'long', 'short' or '?' for a vowel nucleus."""
    marks = set().union(*(letters[j][1] for j in nucleus))
    text = "".join(letters[j][0] for j in nucleus)
    if CIRC in marks or IOTA_SUB in marks:
        return "long"
    if len(nucleus) == 2:
        if final and text in ("αι", "οι"):
            return "short"
        return "long"
    if text in "ηω":
        return "long"
    if text in "εο":
        return "short"
    return "?"


def check_word(word: str):
    """Return a list of problems with one Greek word (empty if none found)."""
    problems = []
    letters = _letters(word)
    if not letters:
        return problems
    for ch in word:
        if ch in LOOKALIKES:
            problems.append(f"contains {LOOKALIKES[ch]}")
    accents = [(i, m & ACCENTS) for i, (b, m) in enumerate(letters) if m & ACCENTS]
    if len(accents) > 1:
        problems.append("more than one accent")
    if not accents and ud.normalize("NFC", word.lower()) not in UNACCENTED:
        problems.append("no accent")

    # Breathings: only on the initial vowel / second vowel of an initial
    # diphthong, or on an initial rho.
    nuclei = _syllables(letters)
    first = letters[0][0]
    allowed = set()
    if first in VOWELS and nuclei:
        allowed = {nuclei[0][-1]}
    elif first == "ρ":
        allowed = {0}
    for i, (b, m) in enumerate(letters):
        has = m & {PSILI, DASIA}
        if has and i not in allowed:
            problems.append(f"breathing on non-initial letter {i + 1}")
    if first in VOWELS and nuclei:
        m = letters[nuclei[0][-1]][1]
        if not (m & {PSILI, DASIA}):
            problems.append("initial vowel lacks breathing")
        if first == "υ" and len(nuclei[0]) == 1 and PSILI in m:
            problems.append("initial upsilon must take rough breathing")
    if first == "ρ" and len(letters) > 1 and DASIA not in letters[0][1]:
        problems.append("initial rho lacks rough breathing")

    # Accent position and type.
    if len(accents) == 1 and nuclei:
        idx, kind = accents[0]
        pos = next((len(nuclei) - k for k, n in enumerate(nuclei) if idx in n), None)
        if pos is None:
            problems.append("accent not on a vowel")
            return problems
        final_len = _length(letters, nuclei[-1], True)
        acc_len = _length(letters, nuclei[-pos], pos == 1)
        if pos > 3:
            problems.append("accent further back than antepenult")
        if CIRC in kind:
            if pos > 2:
                problems.append("circumflex further back than penult")
            if acc_len == "short":
                problems.append("circumflex on a short vowel")
            if pos == 2 and final_len == "long":
                problems.append("circumflex on penult with long final")
        if ACUTE in kind:
            if pos == 3 and final_len == "long":
                problems.append("acute on antepenult with long final")
            if pos == 2 and acc_len == "long" and final_len == "short":
                problems.append("acute on long penult with short final (expect circumflex)")
    return problems


def words(text: str):
    return GREEK_WORD.findall(text)


def strip_diacritics(text: str) -> str:
    """Lower-case, accent-free form for searching and sorting."""
    s = ud.normalize("NFD", text)
    s = "".join(c for c in s if not ud.combining(c))
    return ud.normalize("NFC", s).lower().replace("ς", "σ")
