// Unit tests for the in-app list import (src/xlsx.ts + src/vocabImport.ts).
// Importing OCR's v1.5 spreadsheet must give exactly the hand-checked data/vocab.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { importEntry, importSpreadsheet } from "../src/vocabImport.ts";

const vocab = JSON.parse(readFileSync(new URL("../data/vocab.json", import.meta.url), "utf8")).words;
// OCR's spreadsheet isn't in the repository (© OCR): scripts/fetch_ocr_lists.sh downloads it.
const V15_FILE = new URL("../source/gcse_class_greek_dvl_rvl_v1.5.xlsx", import.meta.url);
const v15 = existsSync(V15_FILE) ? new Uint8Array(readFileSync(V15_FILE)) : null;

test("importing v1.5 reproduces data/vocab.json exactly", { skip: !v15 && "OCR's spreadsheet isn't in source/ (run scripts/fetch_ocr_lists.sh)" }, async () => {
  const { title, entries } = await importSpreadsheet(v15);
  assert.equal(title, "Defined Vocabulary List: For Assessment between 2018 and 2027");
  assert.equal(entries.length, vocab.length);
  entries.forEach((e, i) => {
    const w = vocab[i];
    assert.deepEqual(
      [e.row, e.greek, e.english, e.pos, e.headword, e.sortKey, e.letter],
      [w.source_row, w.greek, w.english, w.pos, w.headword, w.sort_key, w.letter],
      `row ${e.row}`,
    );
    assert.deepEqual(e.errors, [], `row ${e.row}`);
    assert.deepEqual(e.warnings, [], `row ${e.row}`);
  });
  // The repairs the build script reports in data/VALIDATION.md are all made, with reasons.
  assert.equal(entries.filter((e) => e.fixes.length).length, 15);
});

test("an unknown accent mistake is flagged for review, not silently published", () => {
  const e = importEntry(9, "λόγός, λόγου, ὁ", "word");
  assert.ok(e.warnings.some((w) => w.includes("more than one accent")));
  const bad = importEntry(10, "λoγος, λόγου, ὁ", "word"); // Latin o
  assert.ok(bad.errors.some((x) => x.includes("mixes Greek and Latin")));
});

test("not a spreadsheet, or not a vocabulary list", async () => {
  await assert.rejects(importSpreadsheet(new TextEncoder().encode("hello")), /xlsx/);
});
