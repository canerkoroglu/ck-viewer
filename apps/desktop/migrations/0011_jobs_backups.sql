-- Job center pauses that survive Core restarts (SYS-08). kind '*' = everything is paused.
CREATE TABLE job_pauses (
  kind      TEXT PRIMARY KEY,
  paused_at INTEGER NOT NULL
) STRICT;

-- Device preferences (theme, accent, UI layout from the renderer's localStorage), mirrored into the catalog so
-- backups carry them (LIB-11). Values are the raw localStorage strings.
CREATE TABLE device_prefs (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- User-chosen backup folder (LIB-11). Set only from a folder picked in the native dialog; NULL row = default folder.
CREATE TABLE backup_target (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  path   TEXT NOT NULL,
  set_at INTEGER NOT NULL
) STRICT;

-- Everything an applied import changed, so a past run can be undone after a restart (LIB-14). NULL once undone.
ALTER TABLE import_runs ADD COLUMN applied_json TEXT;
