// Unit tests for typed-answer marking (src/answers.ts), run directly by Node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isTypeable, markTyped, senses } from "../src/answers.ts";

const words = JSON.parse(readFileSync(new URL("../data/vocab.json", import.meta.url), "utf8")).words;
const gloss = (headword) => words.find((w) => w.headword === headword).english;
const ok = (english, answer, others) => markTyped(english, answer, others).correct;

test("only bracket-only glosses are multiple-choice only", () => {
  const untypeable = words.filter((w) => !isTypeable(w.english)).map((w) => w.headword);
  assert.deepEqual(untypeable.sort(), ["ἄν", "ἆρα;", "ὦ", "… μέν … δέ"].sort());
});

test("every meaning of every word is accepted when typed as written (without grammar notes)", () => {
  let checked = 0;
  for (const w of words.filter((x) => isTypeable(x.english))) {
    const plain = w.english.replace(/\[[^\]]*\]/g, "").replace(/\((?:[^()]|\([^()]*\))*\)/g, "");
    for (const part of plain.split(/[,;]/).map((p) => p.trim()).filter((p) => /[a-z]{2}/i.test(p))) {
      assert.ok(markTyped(w.english, part).correct, `${w.headword}: "${part}" for "${w.english}"`);
      checked++;
    }
  }
  assert.ok(checked >= 600, `checked ${checked} meanings`);
});

test("common ways of writing the answer are accepted", () => {
  assert.ok(ok("I lead, bring", "lead"));
  assert.ok(ok("I lead, bring", "to bring"));
  assert.ok(ok("I lead, bring", "I lead, bring"));
  assert.ok(ok("I lead, bring", "Bring!"));
  assert.ok(ok("prisoner (of war)", "prisoner"));
  assert.ok(ok("prisoner (of war)", "prisoner of war"));
  assert.ok(ok("I live (in), inhabit, dwell", "live in"));
  assert.ok(ok("it is necessary", "necessary"));
  assert.ok(ok("it is necessary", "it is necessary"));
  assert.ok(ok("I am", "to be"));
  assert.ok(ok("I am amazed at, admire", "amazed at"));
  assert.ok(ok("no-one, nothing, no", "no one"));
  assert.ok(ok(gloss("ἀγορά"), "market place"));
  assert.ok(ok("he/she said (with direct speech)", "he said"));
  assert.ok(ok("the Athenians", "athenians"));
});

test("small slips are accepted and flagged; short words must be exact", () => {
  const m = markTyped("harbour", "harbor");
  assert.deepEqual([m.correct, m.close, m.matched], [true, true, "harbour"]);
  assert.ok(ok("I realise, understand", "realize"));
  assert.ok(ok("messenger", "messanger"));
  assert.ok(ok("field, countryside", "fields"));
  assert.ok(ok("I hear, listen", "hears"));
  assert.ok(!ok("seven", "seen"), "no slip allowed on a 5-letter word");
  assert.ok(!ok("wine", "wind"));
  assert.ok(markTyped("messenger", "messenger").close === false);
});

test("wrong answers, extra wrong meanings and other words' meanings are rejected", () => {
  const others = new Set(words.flatMap((w) => senses(w.english)));
  assert.ok(!ok("I lead, bring", "kill"));
  assert.ok(!ok("I lead, bring", "lead, kill"), "a wrong extra meaning fails");
  assert.ok(!ok("I lead, bring", ""));
  assert.ok(!ok("four", "for", others), "near-miss that is another word's meaning");
  assert.ok(!ok("I murder, kill", "I murdered"), "tense changes are not accepted");
});
