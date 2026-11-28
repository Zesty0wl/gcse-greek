// Unit tests for src/greek.ts (Node runs the TypeScript directly).
// Keeps the server-side checker in step with scripts/greek_check.py.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkEntry, checkWord, clean, headword, letterKey, RULE_EXCEPTIONS } from "../src/greek.ts";

const vocab = JSON.parse(readFileSync(new URL("../data/vocab.json", import.meta.url), "utf8")).words;

test("every word in the validated list passes the TypeScript checker", () => {
  for (const w of vocab) {
    const c = checkEntry(w.greek, w.english);
    assert.deepEqual(c.errors, [], w.greek);
    assert.deepEqual(c.warnings, [], w.greek);
    assert.equal(c.greek, w.greek, "clean() must leave validated text unchanged");
  }
});

test("headword and letter match the Python build for all entries", () => {
  for (const w of vocab) {
    assert.equal(headword(w.greek), w.headword, w.greek);
    assert.equal(letterKey(w.greek), w.sort_key, w.greek);
  }
});

test("repairs the encoding faults found in the OCR spreadsheet", () => {
  assert.equal(clean("᾿Аθῆναι, ᾿Аθηνῶν, αἱ"), "Ἀθῆναι, Ἀθηνῶν, αἱ"); // Cyrillic А + spacing psili
  assert.equal(clean("῾Ελλάς, ῾Ελλάδος, ἡ"), "Ἑλλάς, Ἑλλάδος, ἡ");
  assert.equal(clean("῞Ελλην"), "Ἕλλην");
  assert.equal(clean("δι᾿ ὀλίγου"), "δι’ ὀλίγου");
  assert.equal(clean("θερᾰπαίνης"), "θεραπαίνης");
  assert.equal(clean("γάρ"), "γάρ"); // oxia -> tonos (NFC)
});

test("catches the accent errors that were in the source", () => {
  assert.ok(checkWord("ἄρχή").includes("more than one accent"));
  assert.ok(checkWord("ἔπί").includes("more than one accent"));
  assert.ok(checkWord("αὐτος").includes("no accent"));
  assert.ok(checkWord("τάχιστη").includes("acute on antepenult with long final"));
  assert.ok(checkWord("δούλος").some((p) => p.includes("expect circumflex")));
  assert.ok(checkWord("υδωρ").includes("initial vowel lacks breathing"));
  assert.ok(checkWord("ἀγαθὀς").some((p) => p.startsWith("breathing on non-initial")));
  for (const w of RULE_EXCEPTIONS) assert.ok(w.length > 0);
});

test("errors block lookalike letters; warnings flag rule breaks", () => {
  assert.ok(checkEntry("λoγος", "word").errors.some((e) => e.includes("mixes Greek and Latin")));
  assert.ok(checkEntry("λоγος", "word").errors.some((e) => e.includes("Cyrillic")));
  assert.ok(checkEntry("", "x").errors.length);
  assert.ok(checkEntry("λόγος", "").errors.length);
  const w = checkEntry("ἄρχή, ἀρχῆς, ἡ", "rule");
  assert.deepEqual(w.errors, []);
  assert.ok(w.warnings.some((x) => x.startsWith("ἄρχή")));
  const ok = checkEntry("  ἀγαθός,  ἀγαθή, ἀγαθόν ", " good ");
  assert.deepEqual([ok.errors, ok.warnings, ok.greek, ok.english, ok.headword, ok.letter],
    [[], [], "ἀγαθός, ἀγαθή, ἀγαθόν", "good", "ἀγαθός", "α"]);
  assert.deepEqual(checkEntry("ἄγω + acc", "I lead").errors, [], "Latin grammar notes are allowed");
});
