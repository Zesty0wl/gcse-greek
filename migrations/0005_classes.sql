-- Teacher-owned classes and private teacher areas.
-- Every student belongs to one teacher (and one of that teacher's classes). A teacher only ever sees
-- their own students, classes and word-list changes; edits to the official list are stored per teacher.
PRAGMA defer_foreign_keys = true;

CREATE TABLE classes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX classes_teacher ON classes(teacher_id);

ALTER TABLE users ADD COLUMN teacher_id INTEGER REFERENCES users(id);
ALTER TABLE users ADD COLUMN class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL;
-- Bumped when a teacher sets a new password, so the student's old sessions stop working.
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX users_teacher ON users(teacher_id, class_id);

-- Existing students join the first teacher's account, in a class they can rename.
INSERT INTO classes (teacher_id, name)
  SELECT id, 'My class' FROM users WHERE role = 'teacher' AND EXISTS (SELECT 1 FROM users WHERE role = 'student')
  ORDER BY id LIMIT 1;
UPDATE users SET teacher_id = (SELECT teacher_id FROM classes ORDER BY id LIMIT 1),
                 class_id = (SELECT id FROM classes ORDER BY id LIMIT 1)
  WHERE role = 'student';

-- Words: teacher_id NULL is the official OCR list; otherwise a word that teacher added for their own classes.
-- Rebuilt to drop the global UNIQUE on greek (two teachers may add the same word). The table is recreated
-- under its own name and refilled, so the rows that refer to words find their parents again.
CREATE TABLE words_old AS SELECT * FROM words;
DROP TABLE words;
CREATE TABLE words (
  id         INTEGER PRIMARY KEY,
  teacher_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  greek      TEXT NOT NULL,
  headword   TEXT NOT NULL,
  english    TEXT NOT NULL,
  pos        TEXT NOT NULL CHECK (pos IN ('noun','verb','adjective','pronoun','preposition','other')),
  sort_key   TEXT NOT NULL,
  letter     TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT
);
INSERT INTO words (id, teacher_id, greek, headword, english, pos, sort_key, letter, active, updated_at)
  SELECT w.id, (SELECT e.user_id FROM vocab_edits e WHERE e.word_id = w.id AND e.action = 'create' ORDER BY e.id LIMIT 1),
         w.greek, w.headword, w.english, w.pos, w.sort_key, w.letter, w.active, w.updated_at
  FROM words_old w;
DROP TABLE words_old;
CREATE INDEX words_teacher ON words(teacher_id);

-- One teacher's changes to an official word. NULL content means "as in the official list".
CREATE TABLE word_overrides (
  teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id    INTEGER NOT NULL REFERENCES words(id),
  greek      TEXT,
  headword   TEXT,
  english    TEXT,
  pos        TEXT CHECK (pos IN ('noun','verb','adjective','pronoun','preposition','other')),
  sort_key   TEXT,
  letter     TEXT,
  active     INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (teacher_id, word_id)
);

-- Rebuilt to allow 'reset' (undo a teacher's changes to an official word).
CREATE TABLE vocab_edits_new (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  word_id    INTEGER NOT NULL REFERENCES words(id),
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action     TEXT NOT NULL CHECK (action IN ('create', 'update', 'remove', 'restore', 'reset')),
  before     TEXT,
  after      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO vocab_edits_new SELECT id, word_id, user_id, action, before, after, created_at FROM vocab_edits;
DROP TABLE vocab_edits;
ALTER TABLE vocab_edits_new RENAME TO vocab_edits;
CREATE INDEX vocab_edits_word ON vocab_edits(word_id, user_id, id);
