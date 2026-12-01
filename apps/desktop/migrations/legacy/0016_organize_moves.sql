-- 0016_organize_moves: "Organize into Folders" (LIB-09) journals file moves as file_ops batches.
-- file_ops_journal already accepts op 'move' (0001); the batches table is rebuilt to accept it too and to keep the
-- batch options (JSON: { removeEmpty, createdDirs }) — undo removes the folders the move created once they are empty.
-- No foreign key references file_ops_batches, so the rebuild is safe.
CREATE TABLE file_ops_batches_new (
  id          INTEGER PRIMARY KEY,
  op          TEXT NOT NULL CHECK (op IN ('rename','move')),
  label       TEXT NOT NULL,
  template    TEXT,
  item_count  INTEGER NOT NULL DEFAULT 0,
  state       TEXT NOT NULL CHECK (state IN ('planned','applying','committing','applied','partial','failed','undoing','undo_committing','undone')),
  error       TEXT,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER,
  undone_at   INTEGER,
  options     TEXT
) STRICT;
INSERT INTO file_ops_batches_new(id, op, label, template, item_count, state, error, created_at, finished_at, undone_at)
  SELECT id, op, label, template, item_count, state, error, created_at, finished_at, undone_at FROM file_ops_batches;
DROP TABLE file_ops_batches;
ALTER TABLE file_ops_batches_new RENAME TO file_ops_batches;
CREATE INDEX ix_fops_batches_created ON file_ops_batches(created_at DESC);
CREATE INDEX ix_fops_batches_open ON file_ops_batches(state) WHERE state IN ('planned','applying','committing','undoing','undo_committing');
