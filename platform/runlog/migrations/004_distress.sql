-- #87: the lines an agent wrote starting `DISTRESS:` about its environment, in the order it wrote them. Like 001
-- to 003, this file runs unchanged on SQLite and Postgres.
-- Each column is described in platform/runlog/README.md.

CREATE TABLE distress (
  run_id  TEXT NOT NULL REFERENCES runs (id),
  seq     INTEGER NOT NULL,
  text    TEXT NOT NULL CHECK (text <> ''),
  PRIMARY KEY (run_id, seq)
);
