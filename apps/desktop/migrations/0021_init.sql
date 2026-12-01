-- 0021_init: the complete catalog schema for new catalogs, equivalent to migrations/legacy/0001…0021
-- (tests/migrations.test.ts compares both). Catalogs created before this file are upgraded step by step from
-- migrations/legacy; later schema changes go in new files here (0022_*.sql …).
-- The history and reasoning behind each table and column live in the legacy files and docs/DATABASE_DESIGN.md.

-- Tables ----------------------------------------------------------------------------------------------
CREATE TABLE volumes (
  id            INTEGER PRIMARY KEY,
  fs_uuid       TEXT,
  label         TEXT,
  kind          TEXT NOT NULL DEFAULT 'unknown' CHECK (kind IN ('internal','removable','network','unknown')),
  last_mount    TEXT,
  last_seen_at  INTEGER
) STRICT;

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
  created_at    INTEGER NOT NULL,
  catalog_rel_path TEXT
) STRICT;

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

CREATE TABLE stacks (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('raw_jpeg','burst','manual')),
  cover_photo_id INTEGER,
  cover_manual INTEGER NOT NULL DEFAULT 0 CHECK (cover_manual IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT 0,
  best_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE duplicate_groups (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('exact','size','content','near')),
  keeper_photo_id INTEGER,
  member_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  score      REAL,
  resolved   INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1)),
  created_at INTEGER NOT NULL,
  keeper_manual INTEGER NOT NULL DEFAULT 0 CHECK (keeper_manual IN (0,1)),
  resolved_at INTEGER
) STRICT;

CREATE TABLE duplicate_members (
  group_id   INTEGER NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
  photo_id   INTEGER NOT NULL,
  distance   REAL,
  PRIMARY KEY (group_id, photo_id)
) STRICT, WITHOUT ROWID;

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
  created_at    INTEGER NOT NULL,
  auto_title TEXT,
  day_count INTEGER NOT NULL DEFAULT 1
) STRICT;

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
  updated_at      INTEGER NOT NULL,
  decoder TEXT,
  frame_count INTEGER,
  is_hdr INTEGER NOT NULL DEFAULT 0 CHECK (is_hdr IN (0,1)),
  video_codec TEXT,
  audio_codec TEXT,
  fps REAL,
  has_audio INTEGER CHECK (has_audio IN (0,1)),
  playable TEXT CHECK (playable IN ('native','proxy','unsupported')),
  has_live INTEGER NOT NULL DEFAULT 0 CHECK (has_live IN (0,1)),
  creator TEXT,
  copyright TEXT,
  exposure_under REAL,
  exposure_over REAL,
  rotation INTEGER NOT NULL DEFAULT 0 CHECK (rotation IN (0, 90, 180, 270)),
  rotated_at INTEGER
) STRICT;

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

CREATE TABLE metadata_raw (
  photo_id   INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  format     TEXT NOT NULL CHECK (format IN ('json+deflate')),
  data       BLOB NOT NULL
) STRICT;

CREATE TABLE photo_location (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  lat         REAL NOT NULL, lon REAL NOT NULL, alt REAL,
  source      TEXT NOT NULL CHECK (source IN ('exif','xmp','manual','gpx','inferred')),
  place_id    INTEGER,
  country_cc  TEXT, admin1 TEXT, city TEXT,
  geocoded    INTEGER NOT NULL DEFAULT 0 CHECK (geocoded IN (0,1)),
  original_lat REAL, original_lon REAL
) STRICT;

CREATE TABLE custom_labels (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT, name_fold TEXT NOT NULL DEFAULT '') STRICT;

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

CREATE TABLE tag_closure (
  ancestor_id   INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  descendant_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  depth         INTEGER NOT NULL,
  PRIMARY KEY (ancestor_id, descendant_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE photo_tags (
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  tag_id      INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  status      TEXT NOT NULL CHECK (status IN ('accepted','suggested','rejected')),
  source      TEXT NOT NULL CHECK (source IN ('user','xmp','iptc','ai_local','ai_cloud','rule','import')),
  confidence  REAL,
  model_id    TEXT,
  created_at  INTEGER NOT NULL, model_version TEXT,
  PRIMARY KEY (photo_id, tag_id)
) STRICT, WITHOUT ROWID;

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

CREATE TABLE face_clusters (
  id          INTEGER PRIMARY KEY,
  model_id    TEXT NOT NULL,
  size        INTEGER NOT NULL,
  cover_face_id INTEGER,
  ignored     INTEGER NOT NULL DEFAULT 0 CHECK (ignored IN (0,1)),
  updated_at  INTEGER NOT NULL,
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1))
) STRICT;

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
  created_at    INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  alt_box TEXT,
  detector_version TEXT,
  embedder_version TEXT
) STRICT;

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

CREATE TABLE album_photos (
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  position  REAL NOT NULL,
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (album_id, photo_id)
) STRICT, WITHOUT ROWID;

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
  created_at   INTEGER NOT NULL,
  model_version TEXT,
  confidence REAL CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1)
) STRICT;

CREATE TABLE ai_labels (
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  score      REAL NOT NULL,
  model_id   TEXT NOT NULL,
  bbox       BLOB, model_version TEXT, created_at INTEGER,
  PRIMARY KEY (photo_id, model_id, label)
) STRICT, WITHOUT ROWID;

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

CREATE TABLE file_ops_journal (
  id          INTEGER PRIMARY KEY,
  batch_id    INTEGER NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('rename','move','trash','sidecar_create')),
  file_id     INTEGER REFERENCES files(id) ON DELETE SET NULL,
  from_path   TEXT NOT NULL, to_path TEXT,
  status      TEXT NOT NULL CHECK (status IN ('planned','applied','failed','undone')),
  error       TEXT,
  applied_at  INTEGER,
  photo_id INTEGER,
  role TEXT,
  tmp_path TEXT
) STRICT;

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

CREATE TABLE fts_dirty (photo_id INTEGER PRIMARY KEY) STRICT;

CREATE TABLE face_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE stack_optout (
  photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE
) STRICT;

CREATE TABLE photo_burst (
  photo_id  INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  burst_key TEXT,
  seq       INTEGER
) STRICT;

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

CREATE TABLE xmp_state (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  file_base   TEXT,               -- sidecar values when catalog and sidecar were last reconciled (NULL = unknown)
  cat_base    TEXT,               -- catalog values at that moment
  embedded    TEXT,               -- embedded (in-file) values at the last metadata read
  sidecar     TEXT,               -- sidecar values at the last metadata read (NULL = no sidecar)
  regions     INTEGER NOT NULL DEFAULT 0,  -- FACE-14: CK wrote RegionInfo into the sidecar
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE job_pauses (
  kind      TEXT PRIMARY KEY,
  paused_at INTEGER NOT NULL
) STRICT;

CREATE TABLE device_prefs (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE backup_target (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  path   TEXT NOT NULL,
  set_at INTEGER NOT NULL
) STRICT;

CREATE TABLE person_not_same (
  a          INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  b          INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b),
  CHECK (a < b)
) STRICT, WITHOUT ROWID;

CREATE TABLE collection_summaries (
  id           INTEGER PRIMARY KEY,
  scope        TEXT NOT NULL UNIQUE,
  text         TEXT NOT NULL,
  lang         TEXT,
  origin       TEXT NOT NULL CHECK (origin IN ('local','cloud')),
  model_id     TEXT NOT NULL,
  provider_id  INTEGER,
  photo_count  INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
) STRICT;

CREATE TABLE "file_ops_batches" (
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

CREATE TABLE photo_event_details (
  photo_id      INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  event_type    TEXT CHECK (event_type IN ('concert','theatre','festival','sport','conference','other')),
  event_name    TEXT,
  event_date    TEXT CHECK (event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  event_venue   TEXT,
  event_city    TEXT,
  event_country TEXT,
  name_fold     TEXT,
  venue_fold    TEXT,
  city_fold     TEXT,
  updated_at    INTEGER NOT NULL
) STRICT;

CREATE TABLE photo_event_cast (
  photo_id  INTEGER NOT NULL REFERENCES photo_event_details(photo_id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  name      TEXT NOT NULL,
  name_fold TEXT NOT NULL,
  PRIMARY KEY (photo_id, position)
) STRICT, WITHOUT ROWID;

CREATE TABLE "xmp_conflicts" (
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  field       TEXT NOT NULL CHECK (field IN ('rating','label','title','caption','creator','copyright','keywords',
                                             'event_name','event_cast','event_venue','event_city','event_country')),
  ck_val      TEXT,
  file_val    TEXT,
  detected_at INTEGER NOT NULL,
  PRIMARY KEY (photo_id, field)
) STRICT, WITHOUT ROWID;

CREATE TABLE "import_runs" (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('lightroom','digikam','applephotos','xmp')),
  source_path  TEXT NOT NULL,
  stats_json   TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  applied_json TEXT
) STRICT;

CREATE TABLE photo_shot_signals (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  center      REAL,
  peak        REAL,
  motion      REAL,
  faces       TEXT,
  measured_at INTEGER NOT NULL
) STRICT;

CREATE TABLE burst_scores (
  photo_id   INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  stack_id   INTEGER NOT NULL REFERENCES stacks(id) ON DELETE CASCADE,
  score      REAL NOT NULL,
  components TEXT NOT NULL,
  is_best    INTEGER NOT NULL DEFAULT 0 CHECK (is_best IN (0,1)),
  reasons    TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

-- Full-text search ------------------------------------------------------------------------------------
CREATE VIRTUAL TABLE photo_geo USING rtree(photo_id, min_lat, max_lat, min_lon, max_lon);

CREATE VIRTUAL TABLE photos_fts USING fts5(
  name, folder, title, caption, tags, people, places, camera, ai_text,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

-- Indexes ---------------------------------------------------------------------------------------------
CREATE UNIQUE INDEX ux_volumes_uuid ON volumes(fs_uuid) WHERE fs_uuid IS NOT NULL;

CREATE UNIQUE INDEX ux_roots_path ON roots(current_path) WHERE status <> 'removed';

CREATE UNIQUE INDEX ux_folders_path ON folders(root_id, rel_path);

CREATE INDEX ix_folders_parent ON folders(parent_id);

CREATE INDEX ix_dup_members_photo ON duplicate_members(photo_id);

CREATE INDEX ix_events_start ON events(start_local);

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

CREATE UNIQUE INDEX ux_files_path   ON files(folder_id, name);

CREATE INDEX ix_files_photo         ON files(photo_id);

CREATE INDEX ix_files_quick_hash    ON files(quick_hash) WHERE quick_hash IS NOT NULL;

CREATE INDEX ix_files_content_hash  ON files(content_hash) WHERE content_hash IS NOT NULL;

CREATE INDEX ix_files_size          ON files(size) WHERE role = 'primary';

CREATE INDEX ix_files_missing       ON files(status) WHERE status <> 'present';

CREATE INDEX ix_meta_camera ON photo_metadata(camera_make, camera_model);

CREATE INDEX ix_meta_lens   ON photo_metadata(lens_model);

CREATE INDEX ix_meta_iso    ON photo_metadata(iso);

CREATE INDEX ix_meta_focal  ON photo_metadata(focal_mm);

CREATE INDEX ix_loc_place ON photo_location(country_cc, admin1, city);

CREATE INDEX ix_loc_ungeocoded ON photo_location(photo_id) WHERE geocoded = 0;

CREATE UNIQUE INDEX ux_tags_sibling ON tags(ifnull(parent_id,0), name_fold);

CREATE INDEX ix_tags_path ON tags(path);

CREATE INDEX ix_tag_closure_desc ON tag_closure(descendant_id);

CREATE INDEX ix_photo_tags_tag ON photo_tags(tag_id, status, photo_id);

CREATE INDEX ix_photo_tags_suggested ON photo_tags(photo_id) WHERE status = 'suggested';

CREATE INDEX ix_people_name ON people(name_fold);

CREATE INDEX ix_clusters_size ON face_clusters(size DESC) WHERE ignored = 0;

CREATE INDEX ix_faces_photo     ON faces(photo_id);

CREATE INDEX ix_faces_person    ON faces(person_id, assignment) WHERE person_id IS NOT NULL;

CREATE INDEX ix_faces_cluster   ON faces(cluster_id) WHERE cluster_id IS NOT NULL;

CREATE INDEX ix_faces_suggested ON faces(suggested_person_id, match_score DESC) WHERE assignment = 'suggested';

CREATE INDEX ix_faces_unassigned ON faces(id) WHERE person_id IS NULL AND assignment = 'none';

CREATE INDEX ix_photo_people_photo ON photo_people(photo_id);

CREATE INDEX ix_albums_parent ON albums(parent_id, position);

CREATE INDEX ix_album_photos_order ON album_photos(album_id, position);

CREATE INDEX ix_album_photos_photo ON album_photos(photo_id);

CREATE INDEX ix_ai_desc_photo ON ai_descriptions(photo_id, kind);

CREATE INDEX ix_ai_labels_label ON ai_labels(label, score DESC);

CREATE INDEX ix_pstate_todo ON processing_state(task, status, photo_id) WHERE status IN ('pending','failed');

CREATE INDEX ix_mj_photo ON metadata_journal(photo_id, applied_at);

CREATE INDEX ix_mj_batch ON metadata_journal(batch_id);

CREATE INDEX ix_fops_batch ON file_ops_journal(batch_id);

CREATE INDEX ix_faces_assignment ON faces(assignment, person_id);

CREATE INDEX ix_faces_open       ON faces(photo_id) WHERE assignment IN ('none','suggested','auto');

CREATE INDEX ix_faces_embedder   ON faces(embedder_id);

CREATE INDEX ix_rejections_person ON face_rejections(person_id);

CREATE INDEX ix_events_kind ON events(kind, start_local);

CREATE INDEX ix_dup_groups_open ON duplicate_groups(resolved, kind, member_count);

CREATE INDEX ix_tags_parent ON tags(parent_id);

CREATE INDEX ix_collections_parent ON collections(parent_album_id, position);

CREATE INDEX ix_egress_time ON ai_egress_log(created_at);

CREATE INDEX ix_ai_desc_status ON ai_descriptions(photo_id, status);

CREATE INDEX ix_files_other ON files(photo_id) WHERE role = 'sidecar_other';

CREATE INDEX ix_stacks_kind ON stacks(kind);

CREATE INDEX ix_photo_burst_key ON photo_burst(burst_key) WHERE burst_key IS NOT NULL;

CREATE INDEX ix_trash_items_at ON trash_items(status, trashed_at);

CREATE UNIQUE INDEX ux_custom_labels_fold ON custom_labels(name_fold);

CREATE INDEX ix_pcl_label ON photo_custom_labels(label_id, photo_id);

CREATE INDEX ix_meta_gps_dir ON photo_metadata(gps_dir) WHERE gps_dir IS NOT NULL;

CREATE INDEX ix_person_not_same_b ON person_not_same(b);

CREATE INDEX ix_fops_batches_created ON file_ops_batches(created_at DESC);

CREATE INDEX ix_fops_batches_open ON file_ops_batches(state) WHERE state IN ('planned','applying','committing','undoing','undo_committing');

CREATE INDEX ix_event_details_name ON photo_event_details(name_fold, event_date) WHERE name_fold IS NOT NULL;

CREATE INDEX ix_event_details_venue ON photo_event_details(venue_fold) WHERE venue_fold IS NOT NULL;

CREATE INDEX ix_event_details_city ON photo_event_details(city_fold) WHERE city_fold IS NOT NULL;

CREATE INDEX ix_event_details_date ON photo_event_details(event_date) WHERE event_date IS NOT NULL;

CREATE INDEX ix_event_cast_name ON photo_event_cast(name_fold, photo_id);

CREATE INDEX ix_burst_scores_stack ON burst_scores(stack_id);

CREATE INDEX ix_roots_volume ON roots(volume_id) WHERE volume_id IS NOT NULL;

-- Triggers --------------------------------------------------------------------------------------------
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

CREATE TRIGGER trg_fts_photo_event AFTER UPDATE OF event_id ON photos
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.id); END;

CREATE TRIGGER trg_fts_event_title AFTER UPDATE OF title, place_name ON events
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT id FROM photos WHERE event_id = NEW.id; END;

CREATE TRIGGER trg_faces_model_version_ins AFTER INSERT ON faces
WHEN NEW.detector_id IS NOT NULL OR NEW.embedder_id IS NOT NULL
BEGIN
  UPDATE faces SET detector_version = (SELECT version FROM ai_models WHERE id = NEW.detector_id),
                   embedder_version = (SELECT version FROM ai_models WHERE id = NEW.embedder_id)
  WHERE id = NEW.id;
END;

CREATE TRIGGER trg_faces_model_version_upd AFTER UPDATE OF detector_id, embedder_id ON faces
BEGIN
  UPDATE faces SET detector_version = (SELECT version FROM ai_models WHERE id = NEW.detector_id),
                   embedder_version = (SELECT version FROM ai_models WHERE id = NEW.embedder_id)
  WHERE id = NEW.id;
END;

CREATE TRIGGER trg_collection_summaries_album AFTER DELETE ON albums BEGIN
  DELETE FROM collection_summaries WHERE scope = 'album:' || OLD.id;
END;

CREATE TRIGGER trg_collection_summaries_smart AFTER DELETE ON collections BEGIN
  DELETE FROM collection_summaries WHERE scope = 'smart:' || OLD.id;
END;

CREATE TRIGGER trg_collection_summaries_event AFTER DELETE ON events BEGIN
  DELETE FROM collection_summaries WHERE scope = 'event:' || OLD.id;
END;

CREATE TRIGGER trg_fts_event_details_ins AFTER INSERT ON photo_event_details
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;

CREATE TRIGGER trg_fts_event_details_upd AFTER UPDATE ON photo_event_details
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;

CREATE TRIGGER trg_fts_event_details_del AFTER DELETE ON photo_event_details
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (OLD.photo_id); END;

CREATE TRIGGER trg_fts_event_cast_ins AFTER INSERT ON photo_event_cast
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;

CREATE TRIGGER trg_fts_event_cast_del AFTER DELETE ON photo_event_cast
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (OLD.photo_id); END;

-- Seed rows -----------------------------------------------------------------------------------------
INSERT INTO settings(key, value, updated_at) VALUES ('schema.created', '1', 0);

-- Default tag categories (TAG-04); every tag is its own ancestor at depth 0 (closure invariant).
INSERT INTO tags(uuid, parent_id, name, name_fold, path, kind, created_at)
SELECT lower(hex(randomblob(16))), NULL, c.name, lower(c.name), c.name, 'category', 0
FROM (SELECT 'Family' AS name UNION ALL SELECT 'Vacation' UNION ALL SELECT 'Landscape' UNION ALL SELECT 'Architecture'
      UNION ALL SELECT 'Animals' UNION ALL SELECT 'Food' UNION ALL SELECT 'Events' UNION ALL SELECT 'Documents') c;
INSERT INTO tag_closure(ancestor_id, descendant_id, depth) SELECT id, id, 0 FROM tags;
