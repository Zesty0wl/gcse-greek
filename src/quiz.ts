import { isTypeable } from "./answers";

// Word selection, answer options and the per-word strength score.

export interface Word {
  id: number;
  greek: string;
  headword: string;
  english: string;
  pos: string;
}

export interface WordStat {
  attempts: number;
  correct: number;
  recent: string;
}

export const ROUND_SIZES = [5, 10, 15, 20] as const;
export const MODES = ["smart", "weakest", "new", "random"] as const;
export const POS_FILTERS = ["noun", "verb", "adjective", "pronoun", "preposition", "other"] as const;
const OPTIONS_PER_QUESTION = 4;

/**
 * Strength from 0 (weak) to 1 (strong), or null if never attempted.
 * Smoothed overall accuracy, blended with accuracy over the last five
 * attempts; the recent part counts for more as evidence builds (up to half),
 * so one lucky answer is "good" but "strong" needs a couple in a row.
 */
export function strength(s: WordStat | undefined): number | null {
  if (!s || s.attempts === 0) return null;
  const overall = (s.correct + 1) / (s.attempts + 2);
  if (!s.recent.length) return overall;
  const recent = [...s.recent].filter((c) => c === "1").length / s.recent.length;
  const w = Math.min(s.recent.length, 5) / 10;
  return (1 - w) * overall + w * recent;
}

export type QuestionKind = "choice" | "typed";
/** Strength needed before a word is asked as a typed answer. */
export const TYPED_FROM = 0.6;

/**
 * Multiple choice while a word is new or still being learnt; typed once the student
 * has got it right at least twice, is at 60%+ strength and got it right last time.
 * A wrong typed answer lowers the strength, so the word drops back to multiple choice.
 */
export function questionKind(w: Pick<Word, "english">, s: WordStat | undefined): QuestionKind {
  if (!isTypeable(w.english) || !s || s.correct < 2) return "choice";
  return (strength(s) ?? 0) >= TYPED_FROM && s.recent.endsWith("1") ? "typed" : "choice";
}

// Weighted sampling without replacement (Efraimidis–Spirakis).
function weightedSample<T>(items: T[], weight: (t: T) => number, k: number): T[] {
  return items
    .map((item) => ({ item, key: Math.random() ** (1 / Math.max(weight(item), 1e-6)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, k)
    .map((x) => x.item);
}

export function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function pickWords(
  pool: Word[],
  stats: Map<number, WordStat>,
  size: number,
  mode: (typeof MODES)[number],
): Word[] {
  const smartWeight = (w: Word) => {
    const s = strength(stats.get(w.id));
    return s === null ? 1 : 0.15 + (1 - s) * 1.5;
  };
  if (mode === "random") return shuffle(pool).slice(0, size);
  if (mode === "weakest") {
    const seen = pool
      .filter((w) => strength(stats.get(w.id)) !== null)
      .sort((a, b) => strength(stats.get(a.id))! - strength(stats.get(b.id))!)
      .slice(0, size);
    const rest = shuffle(pool.filter((w) => !seen.includes(w))).slice(0, size - seen.length);
    return shuffle([...seen, ...rest]);
  }
  if (mode === "new") {
    const unseen = shuffle(pool.filter((w) => !stats.has(w.id))).slice(0, size);
    const rest = weightedSample(pool.filter((w) => !unseen.includes(w)), smartWeight, size - unseen.length);
    return shuffle([...unseen, ...rest]);
  }
  return weightedSample(pool, smartWeight, size);
}

/** The individual meanings in an English gloss, normalised for comparison. */
export function senses(english: string): Set<string> {
  return new Set(
    english
      .toLowerCase()
      .replace(/\[.*?\]|\(.*?\)/g, " ")
      .split(/[,;]| or /)
      .map((s) => s.replace(/^\s*(i|to|a|the)\s+/, "").replace(/[^a-z' -]/g, "").trim())
      .filter(Boolean),
  );
}

function clashes(a: Word, b: Word): boolean {
  if (a.english.trim().toLowerCase() === b.english.trim().toLowerCase()) return true;
  const sa = senses(a.english);
  for (const s of senses(b.english)) if (sa.has(s)) return true;
  return false;
}

/**
 * Three wrong answers for `target`, preferring the same part of speech so the
 * right answer cannot be spotted from its shape (e.g. "I ..." for verbs), and
 * never a word that shares a meaning with the right answer.
 */
export function pickDistractors(target: Word, all: Word[]): Word[] {
  const chosen: Word[] = [];
  const ok = (w: Word) => w.id !== target.id && !clashes(w, target) && chosen.every((c) => !clashes(w, c));
  for (const pool of [all.filter((w) => w.pos === target.pos), all]) {
    for (const w of shuffle(pool)) {
      if (chosen.length === OPTIONS_PER_QUESTION - 1) return chosen;
      if (ok(w)) chosen.push(w);
    }
  }
  return chosen;
}

export function buildOptions(target: Word, all: Word[]): number[] {
  return shuffle([target, ...pickDistractors(target, all)]).map((w) => w.id);
}
