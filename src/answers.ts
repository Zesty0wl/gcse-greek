// Marking typed English answers against a vocab gloss such as "I lead, bring".
// Plain functions with no imports, so Node can run them directly in tests and scripts.

const LEADING = /^(i|to|a|an|the|he\/she|he|she|it|they|we|you)\s+/;
const BE = new Set(["am", "is", "are", "be"]);

export function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’‘`]/g, "'")
    .replace(/…|\.\.\./g, " ")
    .replace(/-/g, " ")
    .replace(/[^a-z0-9'/ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Drop leading pronouns/articles and a leading "am/is/are" so "I am willing" ~ "willing". */
function core(text: string): string {
  let s = normalise(text);
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(LEADING, "");
  }
  const words = s.split(" ");
  if (words.length > 1 && BE.has(words[0])) s = words.slice(1).join(" ");
  if (BE.has(s)) s = "be";
  return s;
}

/** Remove the innermost (...) groups until none are left. */
function withoutParens(text: string): string {
  let s = text;
  for (let prev = ""; prev !== s; ) {
    prev = s;
    s = s.replace(/\([^()]*\)/g, " ");
  }
  return s;
}

/** Accepted answers for a gloss: each comma/semicolon-separated meaning, with and without its bracketed parts. */
export function senses(english: string, { coreOnly = false } = {}): string[] {
  const out = new Set<string>();
  const text = english.replace(/\[[^\]]*\]/g, " ");
  // Split on commas/semicolons that are not inside brackets.
  const parts: string[] = [];
  let depth = 0, cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if ((ch === "," || ch === ";") && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  for (const part of parts) {
    for (const variant of coreOnly ? [withoutParens(part)] : [withoutParens(part), part.replace(/[()]/g, " ")]) {
      const s = core(variant);
      if (s && !s.includes("=")) out.add(s);
    }
  }
  return [...out];
}

/** A gloss can be typed if it has at least one real meaning (not just "[introduces a question]" or "O"). */
export function isTypeable(english: string): boolean {
  return senses(english, { coreOnly: true }).some((s) => s.replace(/[^a-z]/g, "").length >= 2);
}

/** Damerau–Levenshtein distance (optimal string alignment). */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const allowedTypos = (n: number) => (n >= 10 ? 2 : n >= 6 ? 1 : 0);
const pluralOf = (a: string, b: string) => a === `${b}s` || a === `${b}es` || b === `${a}s` || b === `${a}es`;

export interface Marked {
  correct: boolean;
  /** Accepted, but not exactly as written in the list (spelling slip or plural). */
  close: boolean;
  /** The meaning their answer was matched to, for "watch the spelling" feedback. */
  matched: string | null;
}

/**
 * Mark a typed answer. Every comma-separated part of the answer must match one of the
 * gloss's meanings, exactly or with a small slip. A slip is never accepted if what they
 * typed is exactly the meaning of a different word on the list (`otherSenses`).
 */
export function markTyped(english: string, answer: string, otherSenses: Set<string> = new Set()): Marked {
  const accepted = senses(english);
  const parts = answer.split(/[,;]/).map(core).filter(Boolean);
  if (!parts.length) return { correct: false, close: false, matched: null };
  let close = false;
  let matched: string | null = null;
  for (const p of parts) {
    const exact = accepted.find((s) => s === p);
    if (exact) { matched ??= exact; continue; }
    if (otherSenses.has(p)) return { correct: false, close: false, matched: null };
    const near = accepted.find((s) => pluralOf(p, s) || distance(p, s) <= allowedTypos(s.length));
    if (!near) return { correct: false, close: false, matched: null };
    close = true;
    matched ??= near;
  }
  return { correct: true, close, matched };
}
