-- TL-33 (#136): one row per decision-model call that grouped a distress line by platform area. Like 001 to 004,
-- this file runs unchanged on SQLite and Postgres. `runs` is unchanged.
-- Each column is described in platform/runlog/README.md.

CREATE TABLE decisions (
  run_id        TEXT NOT NULL REFERENCES runs (id),
  seq           INTEGER NOT NULL,
  model         TEXT NOT NULL,
  question      TEXT NOT NULL,
  answer        TEXT NOT NULL,
  probability   DOUBLE PRECISION,
  confidence    DOUBLE PRECISION,
  input_tokens  INTEGER,
  cost_usd      DOUBLE PRECISION,
  latency_ms    INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq),
  FOREIGN KEY (run_id, seq) REFERENCES distress (run_id, seq)
);
