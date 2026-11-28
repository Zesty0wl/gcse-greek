-- Site admins, and more than one word list.
-- Admins see site-wide usage, manage every account and import word lists (e.g. each new OCR list).
-- A class practises one published list, chosen when the class is created and fixed after that.

ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;

CREATE TABLE word_lists (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,          -- what teachers see, e.g. 'OCR GCSE — exams up to summer 2027'
  title         TEXT NOT NULL,          -- the list's own title, as printed in the spreadsheet
  source_url    TEXT,
  source_sha256 TEXT,                   -- of the imported file, to spot a new version on OCR's site
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  entries       TEXT,                   -- JSON: every imported row with its repairs and checks (kept as a record)
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  published_at  TEXT
);

-- Which words are on which list. A word that is identical on two lists is one word,
-- so a student's progress on it carries over when their class changes list.
CREATE TABLE list_words (
  list_id  INTEGER NOT NULL REFERENCES word_lists(id) ON DELETE CASCADE,
  word_id  INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (list_id, word_id)
);
CREATE INDEX list_words_word ON list_words(word_id);

-- The list in use until now: OCR's v1.5, exams up to summer 2027 (built by scripts/build_vocab.py).
INSERT INTO word_lists (id, name, title, source_url, source_sha256, status, published_at) VALUES
  (1, 'OCR GCSE — exams up to summer 2027', 'Defined Vocabulary List: For Assessment between 2018 and 2027',
   'https://www.ocr.org.uk/Images/gcse_class_greek_dvl_rvl_v1.5.xlsx',
   '29b9e8e6f2a369cdb8162356e525486de443e3d1e385f4c2014aa896936ac65f', 'published', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
-- Every existing word (official, and any a teacher added) is on it.
INSERT INTO list_words (list_id, word_id, position) SELECT 1, id, id FROM words;

-- Set when the class is created; the app never changes it afterwards.
ALTER TABLE classes ADD COLUMN list_id INTEGER REFERENCES word_lists(id);
UPDATE classes SET list_id = 1;

-- Small key/value store, e.g. the result of the last check of OCR's site for new lists.
CREATE TABLE app_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
