-- Students who sign up themselves, class join codes, and email for password resets.

-- 1: a student who signed up themselves. The account is theirs: a teacher they join can see their progress,
-- move them between classes and set a new password, but not rename or delete them ("remove" only unlinks).
-- 0: created by a teacher (or a teacher's own account), as before.
ALTER TABLE users ADD COLUMN own_account INTEGER NOT NULL DEFAULT 0;
-- The word list an independent student chose; a class's list takes priority while they're in one.
ALTER TABLE users ADD COLUMN list_id INTEGER REFERENCES word_lists(id);
-- Optional, only used for password resets, and only once verified. Not unique: a parent may use one email for two children.
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

-- Students who already have an account join a class with this code. NULL = joining is turned off (the default).
ALTER TABLE classes ADD COLUMN join_code TEXT;
CREATE UNIQUE INDEX classes_join_code ON classes(join_code) WHERE join_code IS NOT NULL;

-- One-time links sent by email. Only a hash of the token is stored.
CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  email      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  used_at    TEXT
);
CREATE INDEX email_tokens_user ON email_tokens(user_id, purpose, created_at);
