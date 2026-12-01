-- 0007_fileops_llm: journaled batch file operations (LIB-08) and LLM egress lookups (LLM-06).

-- One row per user-initiated file batch. `state` drives crash recovery of the two-phase rename:
--   applying        phase 1 (sources → hidden temp names); recovery rolls back to the original names
--   committing      phase 2 (temp names → targets);       recovery rolls forward to the targets
--   undoing / undo_committing  the same two phases in reverse for "Undo rename"
CREATE TABLE file_ops_batches (
  id          INTEGER PRIMARY KEY,
  op          TEXT NOT NULL CHECK (op IN ('rename')),
  label       TEXT NOT NULL,
  template    TEXT,
  item_count  INTEGER NOT NULL DEFAULT 0,
  state       TEXT NOT NULL CHECK (state IN ('planned','applying','committing','applied','partial','failed','undoing','undo_committing','undone')),
  error       TEXT,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER,
  undone_at   INTEGER
) STRICT;
CREATE INDEX ix_fops_batches_created ON file_ops_batches(created_at DESC);
CREATE INDEX ix_fops_batches_open ON file_ops_batches(state) WHERE state IN ('planned','applying','committing','undoing','undo_committing');

ALTER TABLE file_ops_journal ADD COLUMN photo_id INTEGER;
ALTER TABLE file_ops_journal ADD COLUMN role TEXT;
ALTER TABLE file_ops_journal ADD COLUMN tmp_path TEXT;

CREATE INDEX IF NOT EXISTS ix_egress_time ON ai_egress_log(created_at);
CREATE INDEX IF NOT EXISTS ix_ai_desc_status ON ai_descriptions(photo_id, status);
