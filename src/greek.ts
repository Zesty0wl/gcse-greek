// Polytonic Greek normalisation and checks for teacher vocab edits.
// A port of scripts/greek_check.py (the checks run on the original import);
// test/greek.test.js holds the two in step against data/vocab.json.

const PSILI = "̓", DASIA = "̔";
const ACUTE = "́", GRAVE = "̀", CIRC = "͂";
const IOTA_SUB = "ͅ", DIAERESIS = "̈";
const ACCENTS = new Set([ACUTE, GRAVE, CIRC]);
const VOWELS = new Set("αεηιουω");
const DIPHTHONGS = new Set(["αι", "ει", "οι", "υι", "αυ", "ευ", "ηυ", "ου"]);

// Written without an accent: proclitics, enclitics, elided forms.
const UNACCENTED = new Set(["ὁ", "ἡ", "οἱ", "αἱ", "εἰ", "εἰς", "ἐν", "ἐκ", "ἐξ", "οὐ", "οὐκ", "οὐχ", "ὡς", "τις", "τι", "γε", "τε", "δι", "τ"]);
// Correct Greek that the accent rules below would flag (see data/VALIDATION.md).
export const RULE_EXCEPTIONS = new Set(["καίπερ", "μήτε", "οὔτε", "ὥστε", "ἥδε", "πόλεως", "μοι", "ν", "ς"]);

const GREEK_WORD = /[Ͱ-Ͽἀ-῿]+/g;
const GREEK_LETTER = /[Ͱ-Ͽἀ-῿]/;
const LATIN_LETTER = /[A-Za-zÀ-ɏ]/;
const CYRILLIC = /[Ѐ-ӿ]/;

export function clean(text: string): string {
  let s = text.replace(/ /g, " ");
  // Cyrillic capitals typed in place of Greek ones.
  s = s.replace(/А/g, "Α").replace(/Е/g, "Ε").replace(/О/g, "Ο");
  // Spacing breathings/accents written before a capital -> combining marks.
  const spacing: Record<string, string> = {
    "᾿": PSILI, "῾": DASIA, "῎": PSILI + ACUTE, "῞": DASIA + ACUTE,
    "῍": PSILI + GRAVE, "῝": DASIA + GRAVE, "῏": PSILI + CIRC, "῟": DASIA + CIRC,
  };
  s = s.replace(/([᾿῾῎῞῍῝῏῟])([Α-Ω])/g, (_, mark: string, cap: string) => cap + spacing[mark]);
  // Any other spacing psili (or modifier apostrophe) is an elision mark.
  s = s.replace(/[᾿ʼ]/g, "’");
  // Vowel-length marks are not used in the list.
  s = s.normalize("NFD").replace(/[̆̄]/g, "").normalize("NFC");
  return s.replace(/[ \t\r\n]+/g, " ").trim().replace(/ ,/g, ",");
}

type Letter = { b: string; m: Set<string> };

function letters(word: string): Letter[] {
  const out: Letter[] = [];
  for (const ch of word.normalize("NFD")) {
    if (/\p{M}/u.test(ch)) out.at(-1)?.m.add(ch);
    else out.push({ b: ch.toLowerCase(), m: new Set() });
  }
  return out;
}

function nuclei(ls: Letter[]): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ls.length; i++) {
    const { b, m } = ls[i];
    if (!VOWELS.has(b)) continue;
    const next = ls[i + 1];
    if (next && VOWELS.has(next.b) && DIPHTHONGS.has(b + next.b) && !next.m.has(DIAERESIS)
      && ![...m].some((x) => ACCENTS.has(x)) && !m.has(IOTA_SUB)) {
      out.push([i, i + 1]);
      i++;
    } else out.push([i]);
  }
  return out;
}

function length(ls: Letter[], n: number[], final: boolean): "long" | "short" | "?" {
  const marks = new Set(n.flatMap((j) => [...ls[j].m]));
  const text = n.map((j) => ls[j].b).join("");
  if (marks.has(CIRC) || marks.has(IOTA_SUB)) return "long";
  if (n.length === 2) return final && (text === "αι" || text === "οι") ? "short" : "long";
  if (text === "η" || text === "ω") return "long";
  if (text === "ε" || text === "ο") return "short";
  return "?";
}

/** Problems with one Greek word under the rules of accentuation (empty if none). */
export function checkWord(word: string): string[] {
  const problems: string[] = [];
  const ls = letters(word);
  if (!ls.length) return problems;
  const accents = ls.flatMap((l, i) => ([...l.m].filter((x) => ACCENTS.has(x)).length ? [{ i, kind: l.m }] : []));
  if (accents.length > 1) problems.push("more than one accent");
  if (!accents.length && !UNACCENTED.has(word.toLowerCase().normalize("NFC"))) problems.push("no accent");

  const ns = nuclei(ls);
  const first = ls[0].b;
  const allowed = new Set<number>();
  if (VOWELS.has(first) && ns.length) allowed.add(ns[0].at(-1)!);
  else if (first === "ρ") allowed.add(0);
  ls.forEach((l, i) => {
    if ((l.m.has(PSILI) || l.m.has(DASIA)) && !allowed.has(i)) problems.push(`breathing on non-initial letter ${i + 1}`);
  });
  if (VOWELS.has(first) && ns.length) {
    const m = ls[ns[0].at(-1)!].m;
    if (!m.has(PSILI) && !m.has(DASIA)) problems.push("initial vowel lacks breathing");
    if (first === "υ" && ns[0].length === 1 && m.has(PSILI)) problems.push("initial upsilon must take rough breathing");
  }
  if (first === "ρ" && ls.length > 1 && !ls[0].m.has(DASIA)) problems.push("initial rho lacks rough breathing");

  if (accents.length === 1 && ns.length) {
    const { i, kind } = accents[0];
    const k = ns.findIndex((n) => n.includes(i));
    if (k < 0) { problems.push("accent not on a vowel"); return problems; }
    const pos = ns.length - k;
    const finalLen = length(ls, ns.at(-1)!, true);
    const accLen = length(ls, ns[k], pos === 1);
    if (pos > 3) problems.push("accent further back than antepenult");
    if (kind.has(CIRC)) {
      if (pos > 2) problems.push("circumflex further back than penult");
      if (accLen === "short") problems.push("circumflex on a short vowel");
      if (pos === 2 && finalLen === "long") problems.push("circumflex on penult with long final");
    }
    if (kind.has(ACUTE)) {
      if (pos === 3 && finalLen === "long") problems.push("acute on antepenult with long final");
      if (pos === 2 && accLen === "long" && finalLen === "short") problems.push("acute on long penult with short final (expect circumflex)");
    }
  }
  return problems;
}

export const greekWords = (text: string): string[] => text.match(GREEK_WORD) ?? [];

export function stripDiacritics(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase().replace(/ς/g, "σ");
}

/** Short label: first form or phrase without grammar notes. Mirrors build_vocab.py. */
export function headword(greek: string): string {
  let first = greek.split(",")[0];
  first = first.replace(/\(cf\..*?\)|\(with .*?\)|\(imperfect.*?\)|\(middle\)|\(acc\/gen.*?\)/g, "");
  first = first.replace(/\s*\+.*$/, "");
  if (first.startsWith("(")) first = first.replace(/[()]/g, "");
  return first.split(/\s+/).filter(Boolean).join(" ");
}

/** Accent-free grouping key; skips a leading article ('ὁ αὐτός' files under α). */
export function letterKey(greek: string): string {
  let ws = greekWords(greek);
  const articles = ["ὁ", "ἡ", "τό", "τὸ"];
  if (ws.length > 1 && articles.includes(ws[0]) && !articles.includes(ws[1])) ws = ws.slice(1);
  return ws.length ? stripDiacritics(ws[0]) : "";
}

export interface Checked {
  greek: string;
  english: string;
  headword: string;
  sortKey: string;
  letter: string;
  /** Must be fixed before saving. */
  errors: string[];
  /** Accent/breathing rule warnings; a teacher may save anyway. */
  warnings: string[];
}

export function checkEntry(greekIn: string, englishIn: string): Checked {
  const greek = clean(greekIn ?? "");
  const english = (englishIn ?? "").replace(/\s+/g, " ").trim();
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!greek) errors.push("Greek is required");
  if (!english) errors.push("English meaning is required");
  if (greek.length > 200 || english.length > 300) errors.push("Too long");
  if (CYRILLIC.test(greek) || CYRILLIC.test(english)) errors.push("Contains Cyrillic letters (a lookalike of Greek)");
  if (/\p{M}/u.test(greek.normalize("NFC"))) errors.push("Contains a stray accent or breathing that is not attached to a letter");
  for (const token of greek.match(/[\p{L}\p{M}]+/gu) ?? []) {
    if (GREEK_LETTER.test(token) && LATIN_LETTER.test(token)) errors.push(`“${token}” mixes Greek and Latin letters`);
  }
  if (greek && !greekWords(greek).length) errors.push("No Greek words found");
  for (const text of [greek, english]) {
    for (const w of greekWords(text)) {
      if (RULE_EXCEPTIONS.has(w)) continue;
      for (const p of checkWord(w)) warnings.push(`${w}: ${p}`);
    }
  }
  const key = letterKey(greek);
  return { greek, english, headword: headword(greek), sortKey: key, letter: key.slice(0, 1), errors, warnings };
}
