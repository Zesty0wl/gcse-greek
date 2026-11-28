-- Usage: when each person was last seen, and which days they used the site (and how many visits).
-- Written by requireUser (src/http.ts) at most every few minutes per person; days are UTC dates.
ALTER TABLE users ADD COLUMN last_seen_at TEXT;

CREATE TABLE user_days (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day      TEXT NOT NULL,                 -- 'YYYY-MM-DD'
  visits   INTEGER NOT NULL DEFAULT 1,    -- a new visit starts after 30 minutes away
  first_at TEXT NOT NULL,
  last_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX user_days_day ON user_days(day);

-- Before visits were recorded, each day with a finished round counts as one visit.
INSERT INTO user_days (user_id, day, visits, first_at, last_at)
  SELECT user_id, substr(completed_at, 1, 10), 1, MIN(started_at), MAX(completed_at)
  FROM rounds WHERE completed_at IS NOT NULL GROUP BY user_id, substr(completed_at, 1, 10);
UPDATE users SET last_seen_at = (SELECT MAX(completed_at) FROM rounds WHERE rounds.user_id = users.id);
