-- Recently Deleted: photos the app moved to the macOS Trash. The photo row is deleted at trash time, so this keeps what
-- Put Back needs (where it lived, how to find it in the Trash, the user's edits) for 30 days. Thumbnails live in
-- thumbs.sqlite `trash_thumbs` keyed by this id (photo ids can be reused by SQLite).
CREATE TABLE trash_items (
  id            INTEGER PRIMARY KEY,
  batch_id      INTEGER NOT NULL,
  photo_id      INTEGER NOT NULL,           -- former photos.id (informational only)
  root_id       INTEGER,                    -- library folder at trash time (may since be removed)
  rel_dir       TEXT NOT NULL DEFAULT '',   -- folder relative to the root
  original_path TEXT NOT NULL,
  name          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  sidecar_path  TEXT,
  sidecar_size  INTEGER,
  media_type    TEXT,
  width         INTEGER,
  height        INTEGER,
  taken_local   INTEGER,
  snapshot      TEXT NOT NULL,              -- JSON TrashSnapshot (rating, label, flag, tags, albums, …)
  trashed_at    INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'trashed' CHECK (status IN ('trashed','restored')),
  restored_at   INTEGER,
  restored_photo_id INTEGER
) STRICT;
CREATE INDEX ix_trash_items_at ON trash_items(status, trashed_at);
