-- Teacher accounts, editable vocabulary, and an audit trail of vocab edits.

ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher'));

-- Removed words are hidden (active = 0) rather than deleted, so students' past rounds and stats stay intact.
ALTER TABLE words ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE words ADD COLUMN updated_at TEXT;

CREATE TABLE vocab_edits (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  word_id    INTEGER NOT NULL REFERENCES words(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  action     TEXT NOT NULL CHECK (action IN ('create', 'update', 'remove', 'restore')),
  before     TEXT,   -- JSON {greek, english, pos} before the change (NULL for create)
  after      TEXT,   -- JSON {greek, english, pos} after the change
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX vocab_edits_word ON vocab_edits(word_id, id);
CREATE INDEX word_stats_word ON word_stats(word_id);
