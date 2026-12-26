-- Krikbuzz Live: PostgreSQL is the durable source of truth.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

CREATE TABLE players (
  id   serial PRIMARY KEY,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'batter' CHECK (role IN ('batter','bowler','allrounder','keeper'))
);

CREATE TABLE matches (
  id              text PRIMARY KEY,
  team_a          text NOT NULL,
  team_b          text NOT NULL,
  status          text NOT NULL DEFAULT 'live' CHECK (status IN ('live','completed')),
  latest_seq      bigint NOT NULL DEFAULT 0,       -- monotonic ball sequence; never reset across cycles
  current_innings int    NOT NULL DEFAULT 1 CHECK (current_innings IN (1,2)),
  cycle           int    NOT NULL DEFAULT 1,
  max_overs       int    NOT NULL DEFAULT 5,
  sim_paused      boolean NOT NULL DEFAULT false,
  sim_interval_ms int,
  result          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE match_players (
  match_id       text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_id      int  NOT NULL REFERENCES players(id),
  team           text NOT NULL,
  batting_order  int  NOT NULL,
  is_bowler      boolean NOT NULL DEFAULT false,
  PRIMARY KEY (match_id, player_id),
  UNIQUE (match_id, team, batting_order)
);

CREATE TABLE innings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id         text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  cycle            int  NOT NULL,
  number           int  NOT NULL CHECK (number IN (1,2)),
  batting_team     text NOT NULL,
  bowling_team     text NOT NULL,
  runs             int  NOT NULL DEFAULT 0,
  wickets          int  NOT NULL DEFAULT 0 CHECK (wickets BETWEEN 0 AND 10),
  legal_balls      int  NOT NULL DEFAULT 0,
  target           int,
  status           text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed')),
  last_over_started int NOT NULL DEFAULT 0,
  striker_id       int  NOT NULL REFERENCES players(id),
  non_striker_id   int  NOT NULL REFERENCES players(id),
  next_batter_pos  int  NOT NULL DEFAULT 2,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, cycle, number)
);

CREATE TABLE balls (
  id               bigserial PRIMARY KEY,
  match_id         text   NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq              bigint NOT NULL,
  innings_id       uuid   NOT NULL REFERENCES innings(id) ON DELETE CASCADE,
  cycle            int    NOT NULL,
  over             int    NOT NULL CHECK (over >= 1),
  ball_in_over     int    NOT NULL CHECK (ball_in_over BETWEEN 0 AND 6),
  batter_id        int    NOT NULL REFERENCES players(id),
  non_striker_id   int    NOT NULL REFERENCES players(id),
  bowler_id        int    NOT NULL REFERENCES players(id),
  runs             int    NOT NULL CHECK (runs BETWEEN 0 AND 6),
  extras           int    NOT NULL DEFAULT 0 CHECK (extras >= 0),
  extra_type       text   CHECK (extra_type IN ('wide','noball')),
  wicket           boolean NOT NULL DEFAULT false,
  wicket_type      text,
  dismissed_id     int    REFERENCES players(id),
  legal            boolean NOT NULL,
  score_runs       int    NOT NULL,
  score_wickets    int    NOT NULL,
  score_legal_balls int   NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT balls_match_seq_uq UNIQUE (match_id, seq),
  CONSTRAINT balls_legal_matches_extra CHECK (legal = (extra_type IS NULL))
);
CREATE INDEX balls_innings_idx ON balls (innings_id, id);
CREATE INDEX balls_innings_over_idx ON balls (innings_id, over);

CREATE TABLE predictions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id       text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings_id     uuid NOT NULL REFERENCES innings(id) ON DELETE CASCADE,
  innings_number int  NOT NULL CHECK (innings_number IN (1,2)),
  over           int  NOT NULL CHECK (over >= 1),
  bucket         text NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','locked','scored','void')),
  points         int,
  actual_runs    int,
  created_at     timestamptz NOT NULL DEFAULT now(),
  locked_at      timestamptz,
  scored_at      timestamptz,
  -- one prediction per user per over (innings_id identifies innings + match cycle)
  CONSTRAINT predictions_one_per_over UNIQUE (user_id, innings_id, over)
);
CREATE INDEX predictions_match_idx ON predictions (match_id, user_id);
CREATE INDEX predictions_innings_over_idx ON predictions (innings_id, over, status);

CREATE TABLE leaderboard (
  match_id   text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points     int  NOT NULL DEFAULT 0,
  correct    int  NOT NULL DEFAULT 0,
  scored     int  NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, user_id)
);
CREATE INDEX leaderboard_points_idx ON leaderboard (match_id, points DESC, updated_at);

CREATE TABLE chat_messages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id          text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text              text NOT NULL,
  moderation_status text NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved','rejected')),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_match_time_idx ON chat_messages (match_id, created_at DESC);

CREATE TABLE commentary (
  id         bigserial PRIMARY KEY,
  match_id   text   NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  ball_seq   bigint NOT NULL,
  text       text   NOT NULL,
  source     text   NOT NULL CHECK (source IN ('llm','fallback')),
  status     text   NOT NULL DEFAULT 'published',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT commentary_match_ball_uq UNIQUE (match_id, ball_seq)
);

CREATE TABLE innings_summaries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id     text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings_id   uuid NOT NULL REFERENCES innings(id) ON DELETE CASCADE,
  data_version bigint NOT NULL,
  highlights   jsonb NOT NULL,
  source       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (innings_id, data_version)
);

CREATE TABLE outbox_events (
  id           bigserial PRIMARY KEY,
  match_id     text NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  type         text NOT NULL,
  seq          bigint,                 -- set only for ball events; non-ball events never advance the ball sequence
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published')),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz
);
CREATE INDEX outbox_pending_idx ON outbox_events (id) WHERE status = 'pending';

-- Database-backed simulator ownership: lease + fencing token.
CREATE TABLE simulator_leases (
  match_id     text PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
  owner        text NOT NULL,
  fence        bigint NOT NULL DEFAULT 1,
  expires_at   timestamptz NOT NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  last_ball_at timestamptz
);
