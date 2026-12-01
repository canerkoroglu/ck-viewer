-- 0001_init: catalog schema (MVP + V1 tables). See docs/DATABASE_DESIGN.md.

CREATE TABLE volumes (
  id            INTEGER PRIMARY KEY,
  fs_uuid       TEXT,
  label         TEXT,
  kind          TEXT NOT NULL DEFAULT 'unknown' CHECK (kind IN ('internal','removable','network','unknown')),
  last_mount    TEXT,
  last_seen_at  INTEGER
) STRICT;
CREATE UNIQUE INDEX ux_volumes_uuid ON volumes(fs_uuid) WHERE fs_uuid IS NOT NULL;

CREATE TABLE roots (
  id            INTEGER PRIMARY KEY,
  volume_id     INTEGER REFERENCES volumes(id),
  current_path  TEXT NOT NULL,
  vol_rel_path  TEXT,
  display_name  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline','relocating','removed')),
  watch         INTEGER NOT NULL DEFAULT 1 CHECK (watch IN (0,1)),
  faces_enabled INTEGER NOT NULL DEFAULT 1 CHECK (faces_enabled IN (0,1)),
  exclude_globs TEXT NOT NULL DEFAULT '[]',
  write_policy  TEXT CHECK (write_policy IN ('catalog','sidecar','embedded')),
  read_only     INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0,1)),
  last_scan_at  INTEGER,
  created_at    INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_roots_path ON roots(current_path) WHERE status <> 'removed';

CREATE TABLE folders (
  id            INTEGER PRIMARY KEY,
  root_id       INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  parent_id     INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  rel_path      TEXT NOT NULL,
  name          TEXT NOT NULL,
  mtime_ms      INTEGER,
  photo_count   INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','missing'))
) STRICT;
CREATE UNIQUE INDEX ux_folders_path ON folders(root_id, rel_path);
CREATE INDEX ix_folders_parent ON folders(parent_id);

CREATE TABLE stacks (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('raw_jpeg','burst','manual')),
  cover_photo_id INTEGER
) STRICT;

CREATE TABLE duplicate_groups (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('exact','size','content','near')),
  keeper_photo_id INTEGER,
  member_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  score      REAL,
  resolved   INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE duplicate_members (
  group_id   INTEGER NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
  photo_id   INTEGER NOT NULL,
  distance   REAL,
  PRIMARY KEY (group_id, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_dup_members_photo ON duplicate_members(photo_id);

CREATE TABLE events (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('event','trip')),
  title         TEXT NOT NULL,
  user_title    INTEGER NOT NULL DEFAULT 0 CHECK (user_title IN (0,1)),
  start_local   INTEGER NOT NULL,
  end_local     INTEGER NOT NULL,
  photo_count   INTEGER NOT NULL DEFAULT 0,
  cover_photo_id INTEGER,
  country_cc    TEXT,
  place_name    TEXT,
  center_lat    REAL,
  center_lon    REAL,
  distance_km   REAL,
  created_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_events_start ON events(start_local);

CREATE TABLE photos (
  id              INTEGER PRIMARY KEY,
  uuid            TEXT NOT NULL UNIQUE,
  media_type      TEXT NOT NULL CHECK (media_type IN ('image','raw','video')),
  format          TEXT NOT NULL,
  width           INTEGER, height INTEGER,
  orientation     INTEGER,
  duration_ms     INTEGER,
  taken_local     INTEGER,
  taken_offset_min INTEGER,
  taken_source    TEXT CHECK (taken_source IN ('exif','xmp','video','filename','mtime','user')),
  imported_at     INTEGER NOT NULL,
  rating          INTEGER NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5),
  color_label     TEXT CHECK (color_label IN ('red','yellow','green','blue','purple')),
  flag            TEXT CHECK (flag IN ('pick','reject')),
  favorite        INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  hidden          INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  title           TEXT,
  caption         TEXT,
  dominant_rgb    INTEGER,
  thumbhash       BLOB,
  thumb_rev       INTEGER NOT NULL DEFAULT 0,      -- 0 none, 1 embedded EXIF thumb, 2 rendered tiers
  phash           INTEGER,
  blur_score      REAL,
  face_count      INTEGER,
  has_gps         INTEGER NOT NULL DEFAULT 0 CHECK (has_gps IN (0,1)),
  stack_id        INTEGER REFERENCES stacks(id) ON DELETE SET NULL,
  dup_group_id    INTEGER REFERENCES duplicate_groups(id) ON DELETE SET NULL,
  event_id        INTEGER REFERENCES events(id) ON DELETE SET NULL,
  user_rev        INTEGER NOT NULL DEFAULT 0,
  xmp_synced_rev  INTEGER NOT NULL DEFAULT 0,
  last_viewed_at  INTEGER,
  updated_at      INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_photos_taken      ON photos(taken_local, id) WHERE hidden = 0;
CREATE INDEX ix_photos_rating     ON photos(rating, taken_local) WHERE hidden = 0;
CREATE INDEX ix_photos_label      ON photos(color_label, taken_local) WHERE color_label IS NOT NULL;
CREATE INDEX ix_photos_flag       ON photos(flag) WHERE flag IS NOT NULL;
CREATE INDEX ix_photos_favorite   ON photos(taken_local) WHERE favorite = 1;
CREATE INDEX ix_photos_imported   ON photos(imported_at);
CREATE INDEX ix_photos_viewed     ON photos(last_viewed_at) WHERE last_viewed_at IS NOT NULL;
CREATE INDEX ix_photos_xmp_dirty  ON photos(id) WHERE xmp_synced_rev < user_rev;
CREATE INDEX ix_photos_dup        ON photos(dup_group_id) WHERE dup_group_id IS NOT NULL;
CREATE INDEX ix_photos_stack      ON photos(stack_id) WHERE stack_id IS NOT NULL;
CREATE INDEX ix_photos_event      ON photos(event_id) WHERE event_id IS NOT NULL;
CREATE INDEX ix_photos_phash      ON photos(phash) WHERE phash IS NOT NULL;

CREATE TABLE files (
  id            INTEGER PRIMARY KEY,
  folder_id     INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  photo_id      INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  role          TEXT NOT NULL CHECK (role IN ('primary','sidecar_xmp','sidecar_other')),
  name          TEXT NOT NULL,
  name_fold     TEXT NOT NULL,
  ext           TEXT NOT NULL,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  ctime_ms      INTEGER,
  inode         TEXT,
  quick_hash    BLOB,
  content_hash  BLOB,
  status        TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','missing','unreadable','trashed')),
  missing_since INTEGER,
  seen_scan_id  INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_files_path   ON files(folder_id, name);
CREATE INDEX ix_files_photo         ON files(photo_id);
CREATE INDEX ix_files_quick_hash    ON files(quick_hash) WHERE quick_hash IS NOT NULL;
CREATE INDEX ix_files_content_hash  ON files(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX ix_files_size          ON files(size) WHERE role = 'primary';
CREATE INDEX ix_files_missing       ON files(status) WHERE status <> 'present';

CREATE TABLE photo_metadata (
  photo_id      INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  camera_make   TEXT, camera_model TEXT, lens_model TEXT, serial TEXT,
  exposure_s    REAL, f_number REAL, iso INTEGER,
  focal_mm      REAL, focal_35mm REAL, flash INTEGER, exposure_bias REAL,
  metering      TEXT, white_balance TEXT,
  color_space   TEXT, icc_desc TEXT, bit_depth INTEGER,
  gps_lat       REAL, gps_lon REAL, gps_alt REAL, gps_dir REAL,
  creator       TEXT, copyright TEXT, headline TEXT,
  iptc_city     TEXT, iptc_state TEXT, iptc_country TEXT,
  software      TEXT,
  extracted_with TEXT NOT NULL,
  extracted_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_meta_camera ON photo_metadata(camera_make, camera_model);
CREATE INDEX ix_meta_lens   ON photo_metadata(lens_model);
CREATE INDEX ix_meta_iso    ON photo_metadata(iso);
CREATE INDEX ix_meta_focal  ON photo_metadata(focal_mm);

CREATE TABLE metadata_raw (
  photo_id   INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  format     TEXT NOT NULL CHECK (format IN ('json+deflate')),
  data       BLOB NOT NULL
) STRICT;

CREATE VIRTUAL TABLE photo_geo USING rtree(photo_id, min_lat, max_lat, min_lon, max_lon);

CREATE TABLE photo_location (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  lat         REAL NOT NULL, lon REAL NOT NULL, alt REAL,
  source      TEXT NOT NULL CHECK (source IN ('exif','xmp','manual','gpx','inferred')),
  place_id    INTEGER,
  country_cc  TEXT, admin1 TEXT, city TEXT,
  geocoded    INTEGER NOT NULL DEFAULT 0 CHECK (geocoded IN (0,1)),
  original_lat REAL, original_lon REAL
) STRICT;
CREATE INDEX ix_loc_place ON photo_location(country_cc, admin1, city);
CREATE INDEX ix_loc_ungeocoded ON photo_location(photo_id) WHERE geocoded = 0;

-- Labels, tags ---------------------------------------------------------------
CREATE TABLE custom_labels (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT) STRICT;
CREATE TABLE photo_custom_labels (
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES custom_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (photo_id, label_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE tags (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT NOT NULL UNIQUE,
  parent_id   INTEGER REFERENCES tags(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  name_fold   TEXT NOT NULL,
  path        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user','category','ai_vocab','imported')),
  color       TEXT,
  synonyms    TEXT NOT NULL DEFAULT '[]',
  exportable  INTEGER NOT NULL DEFAULT 1 CHECK (exportable IN (0,1)),
  photo_count INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_tags_sibling ON tags(ifnull(parent_id,0), name_fold);
CREATE INDEX ix_tags_path ON tags(path);

CREATE TABLE tag_closure (
  ancestor_id   INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  descendant_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  depth         INTEGER NOT NULL,
  PRIMARY KEY (ancestor_id, descendant_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_tag_closure_desc ON tag_closure(descendant_id);

CREATE TABLE photo_tags (
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  status      TEXT NOT NULL CHECK (status IN ('accepted','suggested','rejected')),
  source      TEXT NOT NULL CHECK (source IN ('user','xmp','iptc','ai_local','ai_cloud','rule','import')),
  confidence  REAL,
  model_id    TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (photo_id, tag_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_photo_tags_tag ON photo_tags(tag_id, status, photo_id);
CREATE INDEX ix_photo_tags_suggested ON photo_tags(photo_id) WHERE status = 'suggested';

CREATE TRIGGER trg_photo_tags_protect BEFORE UPDATE ON photo_tags
WHEN OLD.source IN ('user','xmp','iptc','import') AND NEW.source LIKE 'ai_%'
BEGIN SELECT RAISE(ABORT, 'AI may not overwrite manual tag'); END;

CREATE TRIGGER trg_photo_tags_ins AFTER INSERT ON photo_tags WHEN NEW.status = 'accepted'
BEGIN UPDATE tags SET photo_count = photo_count + 1 WHERE id = NEW.tag_id; END;
CREATE TRIGGER trg_photo_tags_del AFTER DELETE ON photo_tags WHEN OLD.status = 'accepted'
BEGIN UPDATE tags SET photo_count = photo_count - 1 WHERE id = OLD.tag_id; END;
CREATE TRIGGER trg_photo_tags_upd AFTER UPDATE OF status ON photo_tags WHEN OLD.status <> NEW.status
BEGIN
  UPDATE tags SET photo_count = photo_count + (NEW.status = 'accepted') - (OLD.status = 'accepted') WHERE id = NEW.tag_id;
END;

-- People & faces ---------------------------------------------------------------
CREATE TABLE people (
  id            INTEGER PRIMARY KEY,
  uuid          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  name_fold     TEXT NOT NULL,
  cover_face_id INTEGER,
  birth_date    TEXT,
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  face_count    INTEGER NOT NULL DEFAULT 0,
  photo_count   INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_people_name ON people(name_fold);

CREATE TABLE face_clusters (
  id          INTEGER PRIMARY KEY,
  model_id    TEXT NOT NULL,
  size        INTEGER NOT NULL,
  cover_face_id INTEGER,
  ignored     INTEGER NOT NULL DEFAULT 0 CHECK (ignored IN (0,1)),
  updated_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_clusters_size ON face_clusters(size DESC) WHERE ignored = 0;

CREATE TABLE faces (
  id            INTEGER PRIMARY KEY,
  photo_id      INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  landmarks     BLOB,
  det_score     REAL,
  quality       REAL,
  sharpness     REAL,
  eyes_sharpness REAL,
  source        TEXT NOT NULL CHECK (source IN ('detector','manual','xmp_mwg')),
  detector_id   TEXT,
  embedder_id   TEXT,
  person_id     INTEGER REFERENCES people(id) ON DELETE SET NULL,
  cluster_id    INTEGER REFERENCES face_clusters(id) ON DELETE SET NULL,
  assignment    TEXT NOT NULL DEFAULT 'none' CHECK (assignment IN ('none','suggested','auto','confirmed','ignored')),
  match_score   REAL,
  suggested_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  imported_name TEXT,
  created_at    INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_faces_photo     ON faces(photo_id);
CREATE INDEX ix_faces_person    ON faces(person_id, assignment) WHERE person_id IS NOT NULL;
CREATE INDEX ix_faces_cluster   ON faces(cluster_id) WHERE cluster_id IS NOT NULL;
CREATE INDEX ix_faces_suggested ON faces(suggested_person_id, match_score DESC) WHERE assignment = 'suggested';
CREATE INDEX ix_faces_unassigned ON faces(id) WHERE person_id IS NULL AND assignment = 'none';

CREATE TABLE face_rejections (
  face_id   INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (face_id, person_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE photo_people (
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (person_id, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_photo_people_photo ON photo_people(photo_id);

-- Albums & collections ----------------------------------------------------------
CREATE TABLE albums (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT NOT NULL UNIQUE,
  parent_id   INTEGER REFERENCES albums(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('album','folder')),
  name        TEXT NOT NULL,
  cover_photo_id INTEGER,
  sort_mode   TEXT NOT NULL DEFAULT 'manual',
  position    REAL NOT NULL DEFAULT 0,
  source      TEXT,                       -- e.g. 'lightroom:<collection id>' when imported
  created_at  INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_albums_parent ON albums(parent_id, position);

CREATE TABLE album_photos (
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  position  REAL NOT NULL,
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (album_id, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_album_photos_order ON album_photos(album_id, position);
CREATE INDEX ix_album_photos_photo ON album_photos(photo_id);

CREATE TABLE collections (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT NOT NULL UNIQUE,
  parent_album_id INTEGER REFERENCES albums(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  rule_json   TEXT NOT NULL,
  rule_version INTEGER NOT NULL DEFAULT 1,
  sort_json   TEXT,
  builtin_key TEXT UNIQUE,
  position    REAL NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

-- AI outputs ----------------------------------------------------------------------
CREATE TABLE ai_models (
  id           TEXT PRIMARY KEY,
  task         TEXT NOT NULL CHECK (task IN ('face_detect','face_embed','image_text_embed','caption','ocr','tagger','detector','llm')),
  version      TEXT NOT NULL,
  family       TEXT NOT NULL,
  embed_dim    INTEGER,
  license_spdx TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  install_path TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
  installed_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ai_descriptions (
  id           INTEGER PRIMARY KEY,
  photo_id     INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('caption','detailed','ocr_text','summary')),
  text         TEXT NOT NULL,
  lang         TEXT,
  origin       TEXT NOT NULL CHECK (origin IN ('local','cloud')),
  model_id     TEXT NOT NULL,
  provider_id  INTEGER,
  status       TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested','accepted','rejected')),
  created_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_ai_desc_photo ON ai_descriptions(photo_id, kind);

CREATE TABLE ai_labels (
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  score      REAL NOT NULL,
  model_id   TEXT NOT NULL,
  bbox       BLOB,
  PRIMARY KEY (photo_id, model_id, label)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_ai_labels_label ON ai_labels(label, score DESC);

-- Pipeline state -------------------------------------------------------------------
CREATE TABLE processing_state (
  photo_id     INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  task         TEXT NOT NULL,
  version      TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending','done','failed','skipped')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  input_fingerprint BLOB,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (task, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_pstate_todo ON processing_state(task, status, photo_id) WHERE status IN ('pending','failed');

-- Journals --------------------------------------------------------------------------
CREATE TABLE metadata_journal (
  id          INTEGER PRIMARY KEY,
  batch_id    INTEGER NOT NULL,
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  target      TEXT NOT NULL CHECK (target IN ('sidecar','embedded')),
  target_path TEXT NOT NULL,
  field       TEXT NOT NULL,
  before_val  TEXT,
  after_val   TEXT,
  applied_at  INTEGER NOT NULL,
  reverted_at INTEGER
) STRICT;
CREATE INDEX ix_mj_photo ON metadata_journal(photo_id, applied_at);
CREATE INDEX ix_mj_batch ON metadata_journal(batch_id);

CREATE TABLE file_ops_journal (
  id          INTEGER PRIMARY KEY,
  batch_id    INTEGER NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('rename','move','trash','sidecar_create')),
  file_id     INTEGER REFERENCES files(id) ON DELETE SET NULL,
  from_path   TEXT NOT NULL, to_path TEXT,
  status      TEXT NOT NULL CHECK (status IN ('planned','applied','failed','undone')),
  error       TEXT,
  applied_at  INTEGER
) STRICT;
CREATE INDEX ix_fops_batch ON file_ops_journal(batch_id);

-- Settings, providers, privacy -------------------------------------------------------
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE llm_providers (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('openai','anthropic','google','openai_compatible','ollama','lmstudio','custom')),
  name         TEXT NOT NULL,
  base_url     TEXT,
  model        TEXT NOT NULL,
  locality     TEXT NOT NULL CHECK (locality IN ('local','cloud')),
  params_json  TEXT NOT NULL DEFAULT '{}',
  secret_blob  BLOB,
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at   INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ai_egress_log (
  id           INTEGER PRIMARY KEY,
  provider_id  INTEGER,
  provider_name TEXT NOT NULL,
  purpose      TEXT NOT NULL,
  photo_count  INTEGER NOT NULL DEFAULT 0,
  fields_sent  TEXT NOT NULL,
  bytes_sent   INTEGER NOT NULL,
  consent      TEXT NOT NULL,
  status       TEXT NOT NULL,
  created_at   INTEGER NOT NULL
) STRICT;

CREATE TABLE net_egress_log (
  id          INTEGER PRIMARY KEY,
  host        TEXT NOT NULL,
  purpose     TEXT NOT NULL,
  bytes       INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE recent_searches (id INTEGER PRIMARY KEY, query TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL) STRICT;

CREATE TABLE import_runs (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('lightroom','digikam','xmp')),
  source_path TEXT NOT NULL,
  stats_json  TEXT NOT NULL DEFAULT '{}',
  status      TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER
) STRICT;

-- Full-text search -------------------------------------------------------------------
CREATE VIRTUAL TABLE photos_fts USING fts5(
  name, folder, title, caption, tags, people, places, camera, ai_text,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);
CREATE TABLE fts_dirty (photo_id INTEGER PRIMARY KEY) STRICT;

CREATE TRIGGER trg_fts_photos AFTER UPDATE OF title, caption ON photos
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.id); END;
CREATE TRIGGER trg_fts_tags_ins AFTER INSERT ON photo_tags
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;
CREATE TRIGGER trg_fts_tags_del AFTER DELETE ON photo_tags
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (OLD.photo_id); END;
CREATE TRIGGER trg_fts_people_ins AFTER INSERT ON photo_people
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;
CREATE TRIGGER trg_fts_people_del AFTER DELETE ON photo_people
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (OLD.photo_id); END;
CREATE TRIGGER trg_fts_loc AFTER UPDATE OF city, admin1, country_cc ON photo_location
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;
CREATE TRIGGER trg_fts_photo_del AFTER DELETE ON photos
BEGIN DELETE FROM photos_fts WHERE rowid = OLD.id; DELETE FROM photo_geo WHERE photo_id = OLD.id; END;

-- photo_people maintenance (confirmed + auto assignments count) ----------------------
CREATE TRIGGER trg_faces_pp_ins AFTER INSERT ON faces
WHEN NEW.person_id IS NOT NULL AND NEW.assignment IN ('confirmed','auto')
BEGIN INSERT OR IGNORE INTO photo_people(photo_id, person_id) VALUES (NEW.photo_id, NEW.person_id); END;

CREATE TRIGGER trg_faces_pp_upd AFTER UPDATE OF person_id, assignment ON faces
BEGIN
  DELETE FROM photo_people WHERE photo_id = OLD.photo_id AND person_id = OLD.person_id
    AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = OLD.photo_id AND f.person_id = OLD.person_id
                    AND f.assignment IN ('confirmed','auto'));
  INSERT OR IGNORE INTO photo_people(photo_id, person_id)
    SELECT NEW.photo_id, NEW.person_id WHERE NEW.person_id IS NOT NULL AND NEW.assignment IN ('confirmed','auto');
END;

CREATE TRIGGER trg_faces_pp_del AFTER DELETE ON faces WHEN OLD.person_id IS NOT NULL
BEGIN
  DELETE FROM photo_people WHERE photo_id = OLD.photo_id AND person_id = OLD.person_id
    AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.photo_id = OLD.photo_id AND f.person_id = OLD.person_id
                    AND f.assignment IN ('confirmed','auto'));
END;

-- Built-in collections ------------------------------------------------------------------
INSERT INTO settings(key, value, updated_at) VALUES ('schema.created', '1', 0);
