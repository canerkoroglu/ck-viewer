-- 0018_apple_photos_import: import runs from an Apple Photos library (`.photoslibrary`), and read-only library folders
-- inside photo library bundles. import_runs is rebuilt so its kind CHECK accepts 'applephotos' (no foreign key
-- references import_runs, so the rebuild is safe).
CREATE TABLE import_runs_new (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('lightroom','digikam','applephotos','xmp')),
  source_path  TEXT NOT NULL,
  stats_json   TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  applied_json TEXT
) STRICT;
INSERT INTO import_runs_new(id, kind, source_path, stats_json, status, created_at, finished_at, applied_json)
  SELECT id, kind, source_path, stats_json, status, created_at, finished_at, applied_json FROM import_runs;
DROP TABLE import_runs;
ALTER TABLE import_runs_new RENAME TO import_runs;

-- A library folder inside a Photos / iPhoto / Aperture library bundle is read in place and never written to: no XMP
-- sidecars (metadata stays in the catalog), renames, moves or trash (see core/protected.ts).
UPDATE roots SET read_only = 1, write_policy = 'catalog'
WHERE lower(current_path) GLOB '*.photoslibrary' OR lower(current_path) GLOB '*.photoslibrary/*'
   OR lower(current_path) GLOB '*.photolibrary' OR lower(current_path) GLOB '*.photolibrary/*'
   OR lower(current_path) GLOB '*.aplibrary' OR lower(current_path) GLOB '*.aplibrary/*';
