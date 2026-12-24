-- A banned fan can still watch, but not chat or predict, and is left out of chat and the leaderboard.
ALTER TABLE users ADD COLUMN banned_at timestamptz;
