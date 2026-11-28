-- Vocabulary: one row per entry of the OCR Defined Vocabulary List (2018–2027).
-- Greek is stored as UTF-8 text in Unicode NFC (precomposed polytonic letters).
CREATE TABLE words (
  id        INTEGER PRIMARY KEY,
  greek     TEXT NOT NULL UNIQUE,   -- full entry as printed, e.g. 'ἄγω, ἄξω, ἤγαγον, ἤχθην'
  headword  TEXT NOT NULL,          -- first form, e.g. 'ἄγω'
  english   TEXT NOT NULL,
  pos       TEXT NOT NULL CHECK (pos IN ('noun','verb','adjective','pronoun','preposition','other')),
  sort_key  TEXT NOT NULL,          -- headword without diacritics, for ordering/search
  letter    TEXT NOT NULL           -- first letter of sort_key, for grouping
);

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,      -- PBKDF2-SHA256, base64
  password_salt TEXT NOT NULL,      -- base64
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE rounds (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  size         INTEGER NOT NULL CHECK (size IN (5,10,15,20)),
  mode         TEXT NOT NULL,
  pos_filter   TEXT,
  started_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT,
  correct      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX rounds_user ON rounds(user_id, started_at);

CREATE TABLE round_questions (
  round_id       INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  word_id        INTEGER NOT NULL REFERENCES words(id),
  options        TEXT NOT NULL,     -- JSON array of word ids, in display order
  chosen_word_id INTEGER REFERENCES words(id),
  is_correct     INTEGER,
  answered_at    TEXT,
  PRIMARY KEY (round_id, position)
);

-- Running totals per student per word; drives the heatmap and word selection.
CREATE TABLE word_stats (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id   INTEGER NOT NULL REFERENCES words(id),
  attempts  INTEGER NOT NULL DEFAULT 0,
  correct   INTEGER NOT NULL DEFAULT 0,
  recent    TEXT NOT NULL DEFAULT '',  -- last 5 results, newest last, e.g. '10111'
  last_seen TEXT,
  PRIMARY KEY (user_id, word_id)
);
