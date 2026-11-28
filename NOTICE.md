# Notices

**GCSE Greek** — copyright © 2026 Neil Johnson (bzwrd). The source code is licensed under the
GNU Affero General Public License, version 3 ([LICENSE](LICENSE)).

Some parts of this repository are not covered by that licence:

- **OCR's vocabulary lists.** The GCSE Classical Greek (J292) Defined Vocabulary Lists are © OCR (Oxford Cambridge and
  RSA Examinations). The word data in `data/vocab.json` and `migrations/0002_seed_words.sql` is taken from them, with the
  corrections listed in `data/VALIDATION.md`, so that students can revise. It is **not** licensed under the AGPL, and
  OCR's original spreadsheets are not included here: download them from
  [OCR's planning and teaching page](https://www.ocr.org.uk/qualifications/gcse/classical-greek-j292-from-2016/planning-and-teaching/)
  (or run `scripts/fetch_ocr_lists.sh`). GCSE Greek is not affiliated with or endorsed by OCR.
- **Fonts.** Gentium Book Plus in `public/fonts/` is © SIL International, licensed under the SIL Open Font License 1.1
  ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
- **Names and logos.** “GCSE Greek”, the λ mark and “bzwrd” identify the hosted service at gcsegreek.co.uk. If you run
  your own copy, please give it a different name. Google, Apple and Cloudflare marks belong to their owners.
