// Turning an OCR Defined Vocabulary List spreadsheet into checked entries, in the app.
// A port of scripts/build_vocab.py: the same repairs, known corrections and part-of-speech
// rules, so importing v1.5 here gives exactly data/vocab.json (test/import.test.js).
// Nothing is published automatically: anything the checks flag is shown to an admin to review.
import { checkEntry, clean, greekWords } from "./greek.ts";
import { readFirstSheet } from "./xlsx.ts";

/** The first row of words in OCR's spreadsheets (title in row 2, notes in rows 4–6). */
const FIRST_ROW = 7;

/**
 * Errors found in OCR's lists, each checked by hand against the declension/conjugation.
 * Keyed on the text as OCR printed it, so the same mistake in a later list is fixed the same way.
 */
export const KNOWN_FIXES: Record<string, [string, string]> = {
  "ἄρχή, ἀρχῆς, ἡ": ["ἀρχή, ἀρχῆς, ἡ", "ἄρχή had two accents and a wrong one on alpha; noun is ἀρχή"],
  "αὐτος, αὐτή, αὐτό": ["αὐτός, αὐτή, αὐτό", "αὐτος was missing its accent"],
  "ἔπί + acc": ["ἐπί + acc", "ἔπί had two accents; preposition is ἐπί"],
  "ἐσπέρα, ἑσπέρας, ἡ": ["ἑσπέρα, ἑσπέρας, ἡ", "nominative had smooth breathing; ἑσπέρα takes rough (as the genitive shows)"],
  "τίμη, τιμῆς, ἡ": ["τιμή, τιμῆς, ἡ", "τίμη had the accent on the wrong syllable; noun is τιμή"],
  "ἔφη (cf. φήμι)": ["ἔφη (cf. φημί)", "φήμι had the accent on the wrong syllable; verb is φημί"],
  "τάχιστος, τάχιστη, τάχιστον": ["τάχιστος, ταχίστη, τάχιστον",
    "τάχιστη had the accent too far back: the feminine ending -η is long, so it is ταχίστη (in OCR's list for 2028)"],
  "ἐγώ ἐμοῦ": ["ἐγώ, ἐμοῦ", "punctuation tidy-up"],
  "εἰδώς, εἰδυῖα, εἰδός, (cf. οἶδα)": ["εἰδώς, εἰδυῖα, εἰδός (cf. οἶδα)", "punctuation tidy-up"],
};

// Part of speech: entries the simple rules get wrong, then the rules themselves.
const POS_OVERRIDES: Record<string, string> = {
  "εἰς τοσοῦτον": "other", "ποῖ;": "other", "οὐ, οὐκ, οὐχ": "other", "ἐκ or ἐξ + gen": "preposition", "ὁ, ἡ, τό": "pronoun",
};
const PRONOUNS = new Set(["αὐτός", "ὁ", "αὐτόν", "ἑαυτόν", "ἐγώ", "ἡμεῖς", "ὑμεῖς", "σύ", "ὅδε", "οὗτος", "ἐκεῖνος", "ὅς", "τις", "τίς", "μηδείς", "οὐδείς"]);
const ARTICLE = /,\s*(ὁ|ἡ|τό|οἱ|αἱ|τά)(\s+and\s+ἡ)?$/;
const CASE_NOTE = /\s*\+\s*(acc|gen|dat)\b/;

function firstWord(greek: string): string {
  const base = greek.replace(/^[(… ]+/, "").trim();
  return greekWords(base)[0] ?? base;
}

export function partOfSpeech(greek: string, english: string): string {
  if (greek in POS_OVERRIDES) return POS_OVERRIDES[greek];
  if (PRONOUNS.has(firstWord(greek))) return "pronoun";
  let base = greek.replace(/\(.*?\)/g, "").trim();
  base = base.replace(/\+.*$/, "").trim().replace(/;+$/, "").trim();
  if (ARTICLE.test(base)) return "noun";
  if (/^(i |\(i\) |it |he\/she |to |knowing|going)/.test(english.toLowerCase())) return "verb";
  const forms = base.split(",").filter((f) => f.trim());
  if (forms.length >= 2 && !forms.some((f) => f.includes("…"))) return "adjective";
  if (CASE_NOTE.test(greek) && greekWords(base).length === 1) return "preposition";
  return "other";
}

export interface ImportedEntry {
  /** Spreadsheet row, for the reviewer. */
  row: number;
  /** As OCR printed it (after Unicode normalisation). */
  source: string;
  greek: string;
  english: string;
  pos: string;
  headword: string;
  sortKey: string;
  letter: string;
  /** Repairs applied automatically, with reasons. */
  fixes: string[];
  /** Must be fixed (or the entry left out) before publishing. */
  errors: string[];
  /** Accent/breathing rule breaks to check by eye; an admin can accept them. */
  warnings: string[];
}

/** One entry from raw spreadsheet text: repairs, known corrections and checks. */
export function importEntry(row: number, rawGreek: string, rawEnglish: string): ImportedEntry {
  const source = rawGreek.normalize("NFC").replace(/\s+/g, " ").trim();
  let greek = clean(rawGreek);
  const fixes: string[] = [];
  if (greek !== source && /[А᾿῾῞ᾰ]/.test(rawGreek)) fixes.push("encoding repair (lookalike or detached character)");
  if (KNOWN_FIXES[greek]) {
    const [after, reason] = KNOWN_FIXES[greek];
    greek = after;
    fixes.push(reason);
  }
  const english = rawEnglish.replace(/\s+/g, " ").trim().replace(/ ;/g, ";");
  const c = checkEntry(greek, english);
  return {
    row, source, greek: c.greek, english: c.english, pos: partOfSpeech(c.greek, c.english),
    headword: c.headword, sortKey: c.sortKey, letter: c.letter, fixes, errors: c.errors, warnings: c.warnings,
  };
}

export interface ImportedList {
  /** The list's own title, e.g. "Defined Vocabulary List: For First Assessment Summer 2028". */
  title: string;
  entries: ImportedEntry[];
}

export async function importSpreadsheet(file: Uint8Array): Promise<ImportedList> {
  const { rows } = await readFirstSheet(file);
  const title = (rows.get(2)?.[0] ?? "").trim();
  if (!/vocabulary list/i.test(title)) {
    throw new Error("This doesn’t look like an OCR Defined Vocabulary List (no title in cell A2)");
  }
  const entries = [...rows]
    .filter(([row, cells]) => row >= FIRST_ROW && (cells[0] ?? "").trim())
    .sort(([a], [b]) => a - b)
    .map(([row, cells]) => importEntry(row, cells[0], cells[1] ?? ""));
  if (!entries.length) throw new Error("No words found in the spreadsheet");
  markDuplicates(entries);
  return { title, entries };
}

/** The same Greek twice in one list is an error on the later entries. */
export function markDuplicates(entries: ImportedEntry[]) {
  const seen = new Map<string, number>();
  for (const e of entries) {
    e.errors = e.errors.filter((x) => !x.startsWith("Same Greek as row"));
    const first = seen.get(e.greek);
    if (first !== undefined) e.errors.push(`Same Greek as row ${first}`);
    else seen.set(e.greek, e.row);
  }
}
