-- More ways to sign in: an emailed code or link, Google and Apple (src/signin.ts).
-- Additive only: existing accounts and passwords are untouched, and the previous build ignores these tables.
-- Accounts made without a password have password_hash = '' (no password matches it).

-- A Google or Apple account linked to one of ours. subject is the provider's permanent id for the person.
CREATE TABLE user_identities (
  provider   TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  subject    TEXT NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (provider, subject)
);
CREATE UNIQUE INDEX user_identities_user ON user_identities(user_id, provider);

-- Emailed sign-in codes. The 6-digit code and the link token are stored only as hashes.
CREATE TABLE login_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL COLLATE NOCASE,
  code_hash  TEXT NOT NULL,
  link_hash  TEXT NOT NULL UNIQUE,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  used_at    TEXT
);
CREATE INDEX login_codes_email ON login_codes(email, created_at);

-- A Google/Apple sign-in in progress (state, PKCE verifier and nonce). Ten minutes, used once.
CREATE TABLE oauth_states (
  state_hash TEXT PRIMARY KEY,
  provider   TEXT NOT NULL,
  intent     TEXT NOT NULL CHECK (intent IN ('signin', 'link')),
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  verifier   TEXT NOT NULL,
  nonce      TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);

-- After proving an email (or a Google/Apple account): a new person finishing sign-up ('signup'), or someone
-- whose email is on several accounts choosing one ('choose'). 30 minutes, used once; only the hash is stored.
CREATE TABLE auth_handoffs (
  token_hash     TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('signup', 'choose')),
  email          TEXT NOT NULL,
  provider       TEXT,
  subject        TEXT,
  suggested_name TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at     TEXT NOT NULL,
  used_at        TEXT
);

CREATE INDEX users_email ON users(email COLLATE NOCASE);
