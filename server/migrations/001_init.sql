-- Krikbuzz Live: initial schema

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name          text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id                text PRIMARY KEY,
  team_a            text NOT NULL,
  team_b            text NOT NULL,
  overs_per_innings int  NOT NULL DEFAULT 20,
  status            text NOT NULL DEFAULT 'live' CHECK (status IN ('scheduled', 'live', 'paused', 'completed')),
  current_cycle     int  NOT NULL DEFAULT 1,
  last_seq          bigint NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS players (
  id            serial PRIMARY KEY,
  match_id      text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  team          text NOT NULL CHECK (team IN ('A', 'B')),
  name          text NOT NULL,
  batting_order int  NOT NULL,
  UNIQUE (match_id, team, batting_order)
);

-- Every delivery, in order. seq is assigned in the same transaction that bumps matches.last_seq.
CREATE TABLE IF NOT EXISTS balls (
  match_id       text   NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq            bigint NOT NULL,
  cycle          int    NOT NULL,
  innings        int    NOT NULL CHECK (innings IN (1, 2)),
  over           int    NOT NULL,           -- 1-based over number
  ball_in_over   int    NOT NULL,           -- 1..6, an illegal ball repeats the number
  batter_id      int    NOT NULL,
  non_striker_id int    NOT NULL,
  bowler_id      int    NOT NULL,
  runs_bat       int    NOT NULL DEFAULT 0,
  extras_type    text   CHECK (extras_type IN ('wide', 'noball', 'bye', 'legbye')),
  extras_runs    int    NOT NULL DEFAULT 0,
  is_legal       boolean NOT NULL,
  wicket_type    text   CHECK (wicket_type IN ('bowled', 'caught', 'lbw', 'runout', 'stumped')),
  dismissed_id   int,
  total_runs     int    NOT NULL,           -- innings total after this ball
  total_wickets  int    NOT NULL,
  legal_balls    int    NOT NULL,           -- legal balls in the innings after this ball
  target         int,                       -- runs needed to win, innings 2 only
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_cycle_idx ON balls (match_id, cycle, seq);

CREATE TABLE IF NOT EXISTS commentary (
  match_id   text   NOT NULL,
  seq        bigint NOT NULL,
  text       text   NOT NULL,
  source     text   NOT NULL DEFAULT 'template',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq),
  FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS predictions (
  id         bigserial PRIMARY KEY,
  match_id   text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle      int  NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings    int  NOT NULL,
  over       int  NOT NULL,
  bucket     text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points     int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, cycle, user_id, innings, over)
);
CREATE INDEX IF NOT EXISTS predictions_over_idx ON predictions (match_id, cycle, innings, over);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         bigserial PRIMARY KEY,
  match_id   text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       text NOT NULL,
  status     text NOT NULL CHECK (status IN ('ok', 'blocked')),
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, id);

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id   text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle      int  NOT NULL,
  innings    int  NOT NULL,
  summary    text NOT NULL,
  highlights jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, cycle, innings)
);
