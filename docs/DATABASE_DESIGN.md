# Database Design — CK Viewer

Status: Draft v0.1 · Date: 2026-11-13
Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [AI_ARCHITECTURE](AI_ARCHITECTURE.md) · [TECHNICAL_DECISIONS](TECHNICAL_DECISIONS.md) (ADR-004, ADR-005)

---

## 1. Storage layout

All paths below are relative to the per-user app data directory (`app.getPath('userData')`) for the **default catalog**. Other catalogs are `<Name>.ckcatalog` folders that hold `catalog.json` (manifest), `catalog.sqlite`, `vectors.sqlite`, `catalog.lock`, `backups/` and (by default) `cache/` themselves; models, logs, map tiles, keys and `catalogs.json` (recent catalogs, last opened) stay machine-scoped in userData (README › Catalogs, `src/main/catalogs.ts`). Library roots of a movable catalog also record `catalog_rel_path` (0020) next to `volume_id`/`vol_rel_path`, and are re-resolved by `src/core/roots.ts` when their folder is gone.

| File | Purpose | Lifecycle | Backed up |
|---|---|---|---|
| `catalog/catalog.sqlite` (+ `-wal`, `-shm`) | Source of truth for all user data: roots, files, photos, ratings, tags, people, faces, albums, settings | Permanent | **Yes** |
| `catalog/vectors.sqlite` | Face and image embeddings + vector indexes (attached as `vec`) | Regenerable but expensive (hours) | Optional (default yes) |
| `cache/thumbs.sqlite` | Thumbnail blobs (≤ 320 px tiers) | Disposable, size-capped LRU | No |
| `cache/previews/<aa>/<photo_id>-<v>.jpg` | 2048 px viewer previews, RAW/HEIC renders | Disposable, size-capped LRU | No |
| `cache/faces/<aa>/<face_id>.webp` | 160 px face crops for People UI | Disposable (regenerated from bbox) | No |
| `geo/geonames.sqlite` | Read-only reverse-geocoding dataset (shipped/updated with app) | Replaced on update | No |
| `models/<model_id>/<version>/…` | ONNX/GGUF model files + `manifest.json` | Managed by model manager | No |
| `logs/*.log` | Rotating JSON logs | 7 days / 50 MB | No |
| `backups/catalog-<ts>.sqlite` | `VACUUM INTO` snapshots | Keep last N (default 5) | — |

**Why split databases:** keeps the catalog small (fast backup, `VACUUM`, integrity check), lets caches be deleted without risk, and isolates large BLOB churn (thumbnails, vectors) from the WAL of the transactional catalog. `ATTACH` gives cross-DB joins when needed (`vec.face_embeddings` ↔ `main.faces`). Transactions spanning attached WAL databases are atomic per database, not globally — the design never requires a cross-DB atomic write (vectors are derived data keyed by catalog IDs; orphans are garbage-collected).

## 2. Connection & PRAGMA policy

Applied on every connection open (main-process DB service and each worker that opens read connections):

```sql
PRAGMA journal_mode = WAL;          -- persistent, set once per DB file
PRAGMA synchronous = NORMAL;        -- durable at checkpoint; safe with WAL against corruption
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -65536;         -- 64 MiB page cache per connection (tunable)
PRAGMA mmap_size = 268435456;       -- 256 MiB mmap for read-heavy paths
PRAGMA wal_autocheckpoint = 2000;   -- pages; plus explicit PASSIVE checkpoint when idle
```

Concurrency model (see SYSTEM_ARCHITECTURE §5):
- **Exactly one writer connection** for `catalog.sqlite`, owned by the DB service in the main process. Workers never write to the catalog directly; they submit write batches to the DB service over MessagePorts. This removes `SQLITE_BUSY` contention and makes write ordering deterministic.
- Read-only connections (`?mode=ro`) may be opened by workers for bulk reads (e.g. listing photos needing face detection).
- `vectors.sqlite` and `thumbs.sqlite` each have a single writer: the AI worker and the thumbnail worker respectively.
- Writes are batched (≤ 500 rows or ≤ 50 ms per transaction) to keep each write transaction under ~10 ms and avoid starving UI reads.

## 3. Conventions

- Primary keys: `INTEGER PRIMARY KEY` (rowid alias) for all hot tables. No UUIDs internally; a `uuid` column exists on entities that may be exported/merged across catalogs (photos, people, tags, albums).
- Time: `INTEGER` Unix epoch **milliseconds UTC** for system times (`created_at`, `updated_at`, `mtime_ms`).
- Capture time: `taken_local` = `INTEGER` ms of the wall-clock time *as if* UTC (sortable "local time"), plus `taken_offset_min` (nullable) when the offset is known (EXIF `OffsetTimeOriginal`, GPS time, or user tz correction). Sorting and "Year = 2025" use `taken_local`; this matches user expectation for photos taken while travelling.
- Booleans: `INTEGER NOT NULL DEFAULT 0 CHECK (x IN (0,1))`.
- Enums: `TEXT` with `CHECK` constraints (readable, migration-friendly).
- Paths: stored **relative to the root** (`folders.rel_path`, `files.name`) with `/` separators; absolute path = `roots.current_path` + rel path. This is what enables drive re-mapping (LIB-06).
- Case: names stored as on disk; a `name_fold` (NFC + casefold) column supports case-insensitive lookups on case-insensitive filesystems.
- `STRICT` tables everywhere (SQLite ≥ 3.37) to catch type errors.
- Soft state over deletes for user-visible entities where recovery matters (`files.status = 'missing'`), hard delete for derived data.

## 4. Entity-relationship overview

```mermaid
erDiagram
  volumes ||--o{ roots : hosts
  roots ||--o{ folders : contains
  folders ||--o{ files : contains
  photos ||--|{ files : "primary + sidecars + pair"
  photos ||--|| photo_metadata : has
  photos ||--o| photo_location : has
  places ||--o{ photo_location : resolves
  photos ||--o{ photo_tags : tagged
  tags ||--o{ photo_tags : applies
  tags ||--o{ tags : parent
  photos ||--o{ photo_custom_labels : has
  photos ||--o{ faces : contains
  faces ||--o| face_embeddings : "vec db"
  people ||--o{ faces : identifies
  face_clusters ||--o{ faces : groups
  people ||--o{ face_rejections : "not this person"
  albums ||--o{ album_photos : orders
  photos ||--o{ album_photos : in
  albums ||--o{ albums : nests
  collections }o--|| albums : "folder"
  photos ||--o{ ai_descriptions : described
  photos ||--o{ image_embeddings : "vec db"
  ai_models ||--o{ image_embeddings : produced
  photos ||--o{ processing_state : pipeline
  processing_jobs ||--o{ processing_state : drives
  photos ||--o{ metadata_journal : history
  llm_providers ||--o{ ai_egress_log : used
  photos }o--o| duplicate_groups : member
  photos }o--o| stacks : member
```

Key distinction: **`files` are physical things on disk; `photos` are catalog assets.** A photo has exactly one *primary* file (the image/video) and zero or more *sidecar* files (`.xmp`, `.aae`). RAW+JPEG pairs are two photos joined by a `stacks` row (so each keeps its own rating, matching Lightroom-style "treat as separate" interop and ACDSee behavior; the stack is displayed as one tile). User data (ratings, tags, faces, albums) attaches to `photos`, so a moved/renamed file only updates `files`, never orphaning user data.

## 5. Schema — catalog.sqlite

DDL below is the **target V1 schema** (migration `0001` creates the MVP subset; later migrations add V1 tables). Comments state intent; indexes follow each table.

### 5.1 Volumes, roots, folders, files

```sql
-- A physical/logical volume. Lets us recognise a drive after it is re-mounted at a new path/letter.
CREATE TABLE volumes (
  id            INTEGER PRIMARY KEY,
  fs_uuid       TEXT,                 -- macOS: DiskArbitration volume UUID; Windows: volume GUID/serial; Linux: /dev/disk/by-uuid
  label         TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('internal','removable','network','unknown')),
  last_mount    TEXT,                 -- last seen mount point / drive letter
  last_seen_at  INTEGER
) STRICT;
CREATE UNIQUE INDEX ux_volumes_uuid ON volumes(fs_uuid) WHERE fs_uuid IS NOT NULL;

-- A library root folder the user added.
CREATE TABLE roots (
  id            INTEGER PRIMARY KEY,
  volume_id     INTEGER REFERENCES volumes(id),
  current_path  TEXT NOT NULL,        -- absolute path as of last successful resolve
  vol_rel_path  TEXT,                 -- path relative to volume mount, used for re-resolution
  display_name  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline','relocating','removed')),
  watch         INTEGER NOT NULL DEFAULT 1 CHECK (watch IN (0,1)),
  faces_enabled INTEGER NOT NULL DEFAULT 1 CHECK (faces_enabled IN (0,1)),
  exclude_globs TEXT NOT NULL DEFAULT '[]',   -- JSON array
  write_policy  TEXT CHECK (write_policy IN ('catalog','sidecar','embedded')), -- NULL = global default
  read_only     INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0,1)),       -- detected or user-set
  last_scan_at  INTEGER,
  created_at    INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_roots_path ON roots(current_path) WHERE status <> 'removed';

CREATE TABLE folders (
  id            INTEGER PRIMARY KEY,
  root_id       INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  parent_id     INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  rel_path      TEXT NOT NULL,        -- '' for the root itself; 'a/b/c'
  name          TEXT NOT NULL,
  mtime_ms      INTEGER,              -- directory mtime for fast "unchanged?" check during rescans
  photo_count   INTEGER NOT NULL DEFAULT 0,   -- direct children, maintained by indexer
  status        TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','missing'))
) STRICT;
CREATE UNIQUE INDEX ux_folders_path ON folders(root_id, rel_path);
CREATE INDEX ix_folders_parent ON folders(parent_id);

CREATE TABLE files (
  id            INTEGER PRIMARY KEY,
  folder_id     INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  photo_id      INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  role          TEXT NOT NULL CHECK (role IN ('primary','sidecar_xmp','sidecar_other')),
  name          TEXT NOT NULL,
  name_fold     TEXT NOT NULL,
  ext           TEXT NOT NULL,        -- lowercased, no dot
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  ctime_ms      INTEGER,
  inode         TEXT,                 -- st_ino (POSIX) / file index (Windows) as text; not stable on all network FS
  quick_hash    BLOB,                 -- xxh3-128 of size || first 64 KiB || last 64 KiB  (fast fingerprint)
  content_hash  BLOB,                 -- BLAKE3-256 of full file, computed lazily (duplicates, move detection fallback)
  status        TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','missing','unreadable','trashed')),
  missing_since INTEGER,
  seen_scan_id  INTEGER NOT NULL      -- mark-and-sweep: last scan that observed this file
) STRICT;
CREATE UNIQUE INDEX ux_files_path   ON files(folder_id, name);
CREATE INDEX ix_files_photo         ON files(photo_id);
CREATE INDEX ix_files_quick_hash    ON files(quick_hash) WHERE quick_hash IS NOT NULL;
CREATE INDEX ix_files_content_hash  ON files(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX ix_files_missing       ON files(status) WHERE status <> 'present';
```

### 5.2 Photos and metadata

Rating/label/flag/favorite live **on `photos`** rather than a separate `ratings` table: they are 1:1, read on every grid query, and combined with date/type in filters. Co-locating them allows covering indexes such as `(rating, taken_local)`. The logical "ratings" entity from the brief is therefore these columns plus `custom_labels`.

```sql
CREATE TABLE photos (
  id              INTEGER PRIMARY KEY,
  uuid            TEXT NOT NULL UNIQUE,
  media_type      TEXT NOT NULL CHECK (media_type IN ('image','raw','video')),
  format          TEXT NOT NULL,      -- 'jpeg','heic','cr3','mp4',...
  width           INTEGER, height INTEGER,   -- oriented (display) dimensions
  orientation     INTEGER,            -- EXIF 1..8
  duration_ms     INTEGER,            -- video
  taken_local     INTEGER,            -- see §3
  taken_offset_min INTEGER,
  taken_source    TEXT CHECK (taken_source IN ('exif','xmp','video','filename','mtime','user')),
  imported_at     INTEGER NOT NULL,
  -- user state ("ratings")
  rating          INTEGER NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 5),
  color_label     TEXT CHECK (color_label IN ('red','yellow','green','blue','purple')),
  flag            TEXT CHECK (flag IN ('pick','reject')),
  favorite        INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  hidden          INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  title           TEXT,
  caption         TEXT,               -- user-authored description (AI text lives in ai_descriptions)
  -- derived
  dominant_rgb    INTEGER,            -- 0xRRGGBB placeholder color
  phash           INTEGER,            -- 64-bit perceptual hash (dHash/pHash), signed int64
  blur_score      REAL,
  face_count      INTEGER,            -- NULL = not processed
  has_gps         INTEGER NOT NULL DEFAULT 0 CHECK (has_gps IN (0,1)),
  stack_id        INTEGER REFERENCES stacks(id) ON DELETE SET NULL,
  dup_group_id    INTEGER REFERENCES duplicate_groups(id) ON DELETE SET NULL,
  -- sync bookkeeping
  user_rev        INTEGER NOT NULL DEFAULT 0,   -- bumps on any user-state change
  xmp_synced_rev  INTEGER NOT NULL DEFAULT 0,   -- last user_rev written to XMP; < user_rev => pending sync
  last_viewed_at  INTEGER,
  updated_at      INTEGER NOT NULL
) STRICT;
-- Grid default sort and the most common filters. Partial indexes keep hidden items out of hot paths.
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
CREATE INDEX ix_photos_unfaced    ON photos(id) WHERE face_count IS NULL;

-- Typed, indexed subset of metadata (1:1). Wide but sparse; only columns used for sort/filter/display.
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
  extracted_with TEXT NOT NULL,      -- e.g. 'exiftool 13.x' — re-extract when extractor upgrades materially
  extracted_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_meta_camera ON photo_metadata(camera_make, camera_model);
CREATE INDEX ix_meta_lens   ON photo_metadata(lens_model);
CREATE INDEX ix_meta_iso    ON photo_metadata(iso);
CREATE INDEX ix_meta_focal  ON photo_metadata(focal_mm);

-- Full metadata dump (all EXIF/IPTC/XMP/MakerNotes groups) for the inspector's "All metadata" panel.
-- Stored compressed; never queried by content.
CREATE TABLE metadata_raw (
  photo_id   INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  format     TEXT NOT NULL CHECK (format IN ('json+zstd','json+deflate')),
  data       BLOB NOT NULL
) STRICT;

-- Spatial index for map bbox queries (R*Tree is compiled into stock SQLite builds incl. better-sqlite3).
CREATE VIRTUAL TABLE photo_geo USING rtree(
  photo_id,            -- = photos.id
  min_lat, max_lat, min_lon, max_lon
);

CREATE TABLE photo_location (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  lat         REAL NOT NULL, lon REAL NOT NULL, alt REAL,
  source      TEXT NOT NULL CHECK (source IN ('exif','xmp','manual','gpx','inferred')),
  place_id    INTEGER,             -- geonames id in geo DB (no FK: different database)
  country_cc  TEXT, admin1 TEXT, city TEXT,  -- denormalised for Places tree & FTS
  original_lat REAL, original_lon REAL       -- value before manual edit (reversibility)
) STRICT;
CREATE INDEX ix_loc_place ON photo_location(country_cc, admin1, city);

CREATE TABLE stacks (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('raw_jpeg','burst','manual')),
  cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL
) STRICT;

CREATE TABLE duplicate_groups (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('exact','near')),
  keeper_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  resolved   INTEGER NOT NULL DEFAULT 0 CHECK (resolved IN (0,1))
) STRICT;
```

### 5.3 Labels, tags, categories

```sql
CREATE TABLE custom_labels (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT,
  name_fold TEXT NOT NULL DEFAULT ''               -- 0011: case-insensitive uniqueness (ux_custom_labels_fold)
) STRICT;
CREATE TABLE photo_custom_labels (
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES custom_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (photo_id, label_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_pcl_label ON photo_custom_labels(label_id, photo_id);

CREATE TABLE tags (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT NOT NULL UNIQUE,
  parent_id   INTEGER REFERENCES tags(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  name_fold   TEXT NOT NULL,
  path        TEXT NOT NULL,          -- 'Places|Europe|Italy' (Lightroom hierarchicalSubject separator)
  kind        TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user','category','ai_vocab','imported')),
  color       TEXT,
  synonyms    TEXT NOT NULL DEFAULT '[]',   -- JSON
  exportable  INTEGER NOT NULL DEFAULT 1 CHECK (exportable IN (0,1)),
  photo_count INTEGER NOT NULL DEFAULT 0,   -- accepted assignments only; maintained by triggers
  created_at  INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_tags_sibling ON tags(ifnull(parent_id,0), name_fold);
CREATE INDEX ix_tags_path ON tags(path);

-- Closure table: O(1)-depth "tag X including descendants" queries for smart albums & filters.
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
  source      TEXT NOT NULL CHECK (source IN ('user','xmp','iptc','ai_local','ai_cloud','rule')),
  confidence  REAL,                   -- AI only
  model_id    TEXT,                   -- AI only, e.g. 'siglip2-base-patch16-224@1'
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (photo_id, tag_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_photo_tags_tag ON photo_tags(tag_id, status, photo_id);
CREATE INDEX ix_photo_tags_suggested ON photo_tags(photo_id) WHERE status = 'suggested';
```

**Invariant (TAG-06):** an AI writer may only `INSERT … ON CONFLICT DO NOTHING` into `photo_tags`. A row with `source IN ('user','xmp','iptc')` or `status = 'rejected'` is never modified by AI processes. Enforced in the repository layer **and** by a trigger:

```sql
CREATE TRIGGER trg_photo_tags_protect BEFORE UPDATE ON photo_tags
WHEN OLD.source IN ('user','xmp','iptc') AND NEW.source LIKE 'ai_%'
BEGIN SELECT RAISE(ABORT, 'AI may not overwrite manual tag'); END;
```

#### Event details ("Shows", 0017)

Concerts, plays, festivals, matches and talks shown in a photo: name, cast, date, venue, city, country, type. These
are the *shown* location texts, separate from the reverse-geocoded `photo_location`.

```sql
CREATE TABLE photo_event_details (
  photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  event_type TEXT CHECK (event_type IN ('concert','theatre','festival','sport','conference','other')),
  event_name TEXT, event_date TEXT /* 'YYYY-MM-DD' */, event_venue TEXT, event_city TEXT, event_country TEXT /* ISO code or name */,
  name_fold TEXT, venue_fold TEXT, city_fold TEXT,   -- Turkish-aware, diacritics-insensitive keys (foldText)
  updated_at INTEGER NOT NULL
) STRICT;                                            -- a row exists exactly while any field is set
CREATE TABLE photo_event_cast (photo_id REFERENCES photo_event_details ON DELETE CASCADE, position, name, name_fold,
  PRIMARY KEY (photo_id, position)) STRICT, WITHOUT ROWID;
-- Partial indexes on name_fold(+event_date), venue_fold, city_fold, event_date; ix_event_cast_name(name_fold, photo_id).
```

XMP (three-way merge, owned fields `event_*`): name → `Iptc4xmpExt:Event`, cast → `Iptc4xmpExt:PersonInImage`, venue →
`Iptc4xmpCore:Location`, city → `photoshop:City`, country → `photoshop:Country` (+ `Iptc4xmpCore:CountryCode` for ISO
codes). Read back from XMP and IPTC-IIM (Sub-location, City, Country-PrimaryLocationName/Code) on first reads. Type and
date are **catalog-only**: IPTC has no event-type field, and its date fields are the capture time. Free text includes
name, cast, venue, city and country (plus their folded forms) through an FTS contributor.

### 5.4 People and faces

```sql
CREATE TABLE people (
  id            INTEGER PRIMARY KEY,
  uuid          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  name_fold     TEXT NOT NULL,
  cover_face_id INTEGER REFERENCES faces(id) ON DELETE SET NULL,
  birth_date    TEXT,                 -- ISO date, optional
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  face_count    INTEGER NOT NULL DEFAULT 0,
  photo_count   INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_people_name ON people(name_fold);

-- Unnamed groupings produced by the clusterer. Become a person when named (cluster row is then deleted).
CREATE TABLE face_clusters (
  id          INTEGER PRIMARY KEY,
  model_id    TEXT NOT NULL,
  size        INTEGER NOT NULL,
  cover_face_id INTEGER,
  ignored     INTEGER NOT NULL DEFAULT 0 CHECK (ignored IN (0,1)),
  locked      INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1)),  -- merged by the user: kept out of batch re-clustering (0014)
  updated_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_clusters_size ON face_clusters(size DESC) WHERE ignored = 0;

CREATE TABLE faces (
  id            INTEGER PRIMARY KEY,
  photo_id      INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  -- normalised [0,1] coordinates in the *oriented* image space
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  landmarks     BLOB,                 -- 5×(x,y) float32, normalised
  det_score     REAL,                 -- detector confidence
  quality       REAL,                 -- size/blur/pose composite; low-quality faces excluded from clustering
  source        TEXT NOT NULL CHECK (source IN ('detector','manual','xmp_mwg')),
  detector_id   TEXT,                 -- model id@version
  embedder_id   TEXT,
  person_id     INTEGER REFERENCES people(id) ON DELETE SET NULL,
  cluster_id    INTEGER REFERENCES face_clusters(id) ON DELETE SET NULL,
  assignment    TEXT NOT NULL DEFAULT 'none'
                CHECK (assignment IN ('none','suggested','auto','confirmed','ignored')),
  match_score   REAL,                 -- cosine similarity that produced suggested/auto assignment
  suggested_person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_faces_photo     ON faces(photo_id);
CREATE INDEX ix_faces_person    ON faces(person_id, assignment) WHERE person_id IS NOT NULL;
CREATE INDEX ix_faces_cluster   ON faces(cluster_id) WHERE cluster_id IS NOT NULL;
CREATE INDEX ix_faces_suggested ON faces(suggested_person_id, match_score DESC) WHERE assignment = 'suggested';
CREATE INDEX ix_faces_unassigned ON faces(id) WHERE person_id IS NULL AND assignment = 'none';

-- Explicit "not this person" constraints (FACE-06). The matcher never re-suggests these pairs.
CREATE TABLE face_rejections (
  face_id   INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (face_id, person_id)
) STRICT, WITHOUT ROWID;

-- Dismissed merge suggestions ("Not the same person", FACE-09; migration 0014). Never suggested again.
CREATE TABLE person_not_same (
  a          INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  b          INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b),
  CHECK (a < b)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_person_not_same_b ON person_not_same(b);

-- "Search by people" join helper: fast AND queries (photo must have all N people).
-- Maintained by triggers on faces; only confirmed+auto assignments count.
CREATE TABLE photo_people (
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (person_id, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_photo_people_photo ON photo_people(photo_id);
```

Assignment state machine:

```mermaid
stateDiagram-v2
  [*] --> none: detected
  none --> auto: score ≥ T_auto & margin ok
  none --> suggested: T_suggest ≤ score < T_auto
  none --> confirmed: user names cluster / assigns
  suggested --> confirmed: user accepts
  suggested --> none: user rejects (adds face_rejections)
  auto --> confirmed: user confirms (implicit on person review)
  auto --> none: user rejects (adds face_rejections)
  confirmed --> none: user removes/moves (moves → confirmed elsewhere)
  none --> ignored: user ignores face
  ignored --> none: un-ignore
```

`confirmed` assignments are never changed by automatic processes; re-running recognition only touches `none`, `suggested`, and `auto` rows.

`photo_metadata.gps_*` holds coordinates **as read from the file**; `photo_location` holds the **effective** location (file, manual, or GPX). Editing GPS changes `photo_location` (keeping `original_*`) and queues a sidecar write; it never mutates `photo_metadata` until the next re-extraction reads the new sidecar.

### 5.5 Albums and collections

```sql
-- Manual albums and album folders (containers). Smart collections may live inside album folders.
CREATE TABLE albums (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT NOT NULL UNIQUE,
  parent_id   INTEGER REFERENCES albums(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('album','folder')),
  name        TEXT NOT NULL,
  cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  sort_mode   TEXT NOT NULL DEFAULT 'manual',
  position    REAL NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_albums_parent ON albums(parent_id, position);

CREATE TABLE album_photos (
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  photo_id  INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  position  REAL NOT NULL,            -- fractional indexing: insert between without renumbering
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (album_id, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_album_photos_order ON album_photos(album_id, position);
CREATE INDEX ix_album_photos_photo ON album_photos(photo_id);

-- Smart albums / dynamic collections. Membership is never materialised (COL-05).
CREATE TABLE collections (
  id          INTEGER PRIMARY KEY,
  uuid        TEXT NOT NULL UNIQUE,
  parent_album_id INTEGER REFERENCES albums(id) ON DELETE CASCADE,  -- must be kind='folder'
  name        TEXT NOT NULL,
  rule_json   TEXT NOT NULL,           -- versioned rule AST, see §8
  rule_version INTEGER NOT NULL DEFAULT 1,
  sort_json   TEXT,
  builtin_key TEXT UNIQUE,             -- 'favorites','unrated','unidentified_faces',... NULL for user-made
  position    REAL NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
```

### 5.6 AI outputs

```sql
CREATE TABLE ai_models (
  id           TEXT PRIMARY KEY,       -- 'scrfd-10g@1', 'siglip2-b16-224@1'
  task         TEXT NOT NULL CHECK (task IN ('face_detect','face_embed','image_text_embed','caption','ocr','tagger','detector','llm')),
  version      TEXT NOT NULL,
  family       TEXT NOT NULL,
  embed_dim    INTEGER,
  license_spdx TEXT NOT NULL,          -- shown in UI; 'LicenseRef-…' for custom
  sha256       TEXT NOT NULL,
  install_path TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
  installed_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_ai_models_active ON ai_models(task) WHERE active = 1;

CREATE TABLE ai_descriptions (
  id           INTEGER PRIMARY KEY,
  photo_id     INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('caption','detailed','ocr_text','summary')),
  text         TEXT NOT NULL,
  lang         TEXT,
  origin       TEXT NOT NULL CHECK (origin IN ('local','cloud')),
  model_id     TEXT NOT NULL,          -- local model id or 'provider:model'
  provider_id  INTEGER REFERENCES llm_providers(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested','accepted','rejected')),
  created_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_ai_desc_photo ON ai_descriptions(photo_id, kind);

-- Detected objects / zero-shot labels (feeds tag suggestions; kept separate so vocab changes don't touch photo_tags).
CREATE TABLE ai_labels (
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,            -- vocabulary key
  score      REAL NOT NULL,
  model_id   TEXT NOT NULL,
  bbox       BLOB,                     -- optional 4×float32 for detectors
  PRIMARY KEY (photo_id, model_id, label)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_ai_labels_label ON ai_labels(label, score DESC);
```

Provenance and quality columns (migration 0014): `photo_tags.model_version`, `ai_labels.model_version` / `created_at`, `ai_descriptions.model_version` / `confidence` (NULL when the provider reports none), `faces.detector_version` / `embedder_version` (stamped from `ai_models` by triggers), and `photos.exposure_under` / `exposure_over` (0–1 shadow/highlight clipping severity, NULL until measured). On-device zero-shot labels (AI-04) are written to `ai_labels` and surfaced as `ai_local` tag suggestions.

```sql
-- AI summaries of an album / smart album / event (LLM-05); scope 'album:<id>' | 'smart:<id>' | 'event:<id>'.
-- AFTER DELETE triggers on albums, collections and events remove the summary of a deleted collection.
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
```

### 5.7 Processing pipeline state and jobs

Two levels: a **user-visible job** (e.g. "Index faces in ~/Pictures") and **per-photo task state**. Resumability comes from per-photo state, not from job checkpoints: a restarted job simply re-queries "photos whose state for task T is not `done` at version V".

```sql
CREATE TABLE processing_jobs (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL,          -- 'scan','metadata','thumbnail','faces','embed','geocode','dedupe','xmp_sync','reindex'
  scope_json   TEXT NOT NULL,          -- {"root_id":3} | {"photo_ids":[…]} | {"query":…}
  status       TEXT NOT NULL CHECK (status IN ('queued','running','paused','completed','failed','cancelled')),
  priority     INTEGER NOT NULL DEFAULT 100,  -- lower = sooner; interactive requests use 0
  total        INTEGER, done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
  error        TEXT,
  created_at   INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, heartbeat_at INTEGER
) STRICT;
CREATE INDEX ix_jobs_active ON processing_jobs(status, priority) WHERE status IN ('queued','running','paused');

CREATE TABLE processing_state (
  photo_id     INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  task         TEXT NOT NULL,          -- 'metadata','thumb','preview','phash','faces','embed:<model>','geocode','xmp'
  version      TEXT NOT NULL,          -- pipeline/model version; mismatch => stale => redo
  status       TEXT NOT NULL CHECK (status IN ('pending','done','failed','skipped')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  input_fingerprint BLOB,             -- files.quick_hash at processing time; change => redo
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (task, photo_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_pstate_todo ON processing_state(task, status) WHERE status IN ('pending','failed');

-- Job center pauses that survive Core restarts (SYS-08); kind '*' = everything paused.
CREATE TABLE job_pauses (
  kind      TEXT PRIMARY KEY,
  paused_at INTEGER NOT NULL
) STRICT;
```

Library-wide jobs (export, import, duplicates, events, stacks, map packs, AI runs) run through the scheduler's `startJob` handle and honour pause/cancel at checkpoints. `import_runs.applied_json` (migration 0011) records everything an applied import changed, so a past run can be undone after a restart; NULL once undone.

Retry policy: `failed` rows with `attempts < 3` are retried with exponential backoff at the next job run; `attempts ≥ 3` are surfaced in the job center "failed items" list and only retried on explicit user action.

### 5.8 Journals (reversibility)

```sql
-- Every metadata write to sidecar/embedded storage (META-05).
CREATE TABLE metadata_journal (
  id          INTEGER PRIMARY KEY,
  batch_id    INTEGER NOT NULL,        -- groups one user action
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  target      TEXT NOT NULL CHECK (target IN ('sidecar','embedded')),
  target_path TEXT NOT NULL,
  field       TEXT NOT NULL,           -- ExifTool tag name, e.g. 'XMP-xmp:Rating'
  before_val  TEXT,                    -- JSON; NULL = absent
  after_val   TEXT,
  pre_hash    BLOB,                    -- BLAKE3 of target file before write (detect external edits before revert)
  applied_at  INTEGER NOT NULL,
  reverted_at INTEGER
) STRICT;
CREATE INDEX ix_mj_photo ON metadata_journal(photo_id, applied_at);
CREATE INDEX ix_mj_batch ON metadata_journal(batch_id);

-- Sidecar three-way merge (META-02/06, migration 0011). Owned fields: rating(+flag), label, title, caption,
-- creator, copyright, keywords; values are normalised JSON. A field is written only when CK changed it since the last
-- reconcile; a field only another app changed is adopted; a field both changed becomes an xmp_conflicts row and is
-- never overwritten until the user picks Keep CK value / Use file value / Merge (keywords).
CREATE TABLE xmp_state (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  file_base   TEXT,                    -- sidecar values at the last reconcile (NULL = unknown)
  cat_base    TEXT,                    -- catalog values at that moment
  embedded    TEXT,                    -- embedded values at the last metadata read (inspector differences)
  sidecar     TEXT,                    -- sidecar values at the last metadata read
  regions     INTEGER NOT NULL DEFAULT 0,  -- CK wrote RegionInfo (FACE-14: removed again when stale)
  updated_at  INTEGER NOT NULL
) STRICT;
CREATE TABLE xmp_conflicts (
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  field TEXT NOT NULL, ck_val TEXT, file_val TEXT, detected_at INTEGER NOT NULL,
  PRIMARY KEY (photo_id, field)
) STRICT, WITHOUT ROWID;
-- "Revert Metadata Change" restores the latest unreverted batch of a photo: a changed owned field journals all of its
-- tags; a field is reverted only while the sidecar still holds the journaled after-value; the revert is journaled too.

-- Rename / move / trash operations on originals (LIB-08/09/12).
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
```

File operations are two-phase: rows are inserted as `planned` in one transaction, then executed one by one, each flipping to `applied`/`failed`. On crash, startup recovery inspects `planned` rows and checks the filesystem to determine whether each op happened.

Renames (LIB-08) and moves (LIB-09 "Organize into Folders") are grouped in `file_ops_batches` (op `rename`/`move`, a `state` that drives recovery: `applying` rolls back, `committing` rolls forward, `undoing`/`undo_committing` likewise for undo; `options` JSON for moves since 0016: `removeEmpty`, `createdDirs`). Phase 1 moves each source to a hidden temp name in its target folder (cross-volume moves copy + delete there), phase 2 renames temp → target. Moves run both phases per chunk of photos (job center progress, pause, cancel) while new scans are held, and update `files.folder_id`/`name` in place — target folders get catalog rows on demand, emptied source folders are optionally removed (and the folders a move created are removed again by its undo).

### 5.9 Settings, providers, privacy

```sql
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,         -- dotted, e.g. 'faces.threshold.auto'
  value      TEXT NOT NULL,            -- JSON, validated by zod schema on read & write
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE llm_providers (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('openai','anthropic','google','openai_compatible','ollama','lmstudio','custom')),
  name         TEXT NOT NULL,
  base_url     TEXT,
  model        TEXT NOT NULL,
  locality     TEXT NOT NULL CHECK (locality IN ('local','cloud')),  -- derived from URL (loopback/LAN) but user-confirmable
  params_json  TEXT NOT NULL DEFAULT '{}',  -- temperature, max_tokens, context_length, timeout_ms, vision
  secret_blob  BLOB,                   -- API key encrypted with Electron safeStorage; never decrypted outside main
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at   INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ai_egress_log (
  id           INTEGER PRIMARY KEY,
  provider_id  INTEGER REFERENCES llm_providers(id) ON DELETE SET NULL,
  provider_name TEXT NOT NULL,         -- snapshot, survives provider deletion
  purpose      TEXT NOT NULL,          -- 'caption','tags','query_rewrite','chat','analyze'
  photo_count  INTEGER NOT NULL DEFAULT 0,
  fields_sent  TEXT NOT NULL,          -- JSON list of metadata fields included
  bytes_sent   INTEGER NOT NULL,
  consent      TEXT NOT NULL CHECK (consent IN ('per_request','session')),
  status       TEXT NOT NULL,          -- 'ok','error','cancelled'
  created_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_egress_time ON ai_egress_log(created_at);

CREATE TABLE recent_searches (
  id INTEGER PRIMARY KEY, query TEXT NOT NULL, created_at INTEGER NOT NULL
) STRICT;

-- Renderer device preferences (theme, accent, layout: raw localStorage strings), mirrored so backups carry them (LIB-11).
CREATE TABLE device_prefs (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- User-chosen backup folder (LIB-11), set only from a folder picked in the native dialog; no row = default folder.
CREATE TABLE backup_target (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  path   TEXT NOT NULL,
  set_at INTEGER NOT NULL
) STRICT;
```

Settings that main needs before Core is up (offline mode, crash reports, cache location, UI language) are mirrored per device in `userData/boot-prefs.json`, not in the catalog.

Internal bookkeeping rows in `settings` (not user-editable, not in SETTINGS_SCHEMA): `internal.eventTitleLocale` — the UI language automatic event titles were generated in (a different language at startup triggers a full recompute; user-renamed titles are never touched); `internal.ftsCountryLocales` — the languages whose country names are in the full-text index (a change re-indexes once at startup).

### 5.10 Full-text search

```sql
-- Contentless-delete FTS5 table (SQLite ≥ 3.43) keyed by photos.id: small on disk, supports DELETE.
CREATE VIRTUAL TABLE photos_fts USING fts5(
  name, folder, title, caption, tags, people, places, camera, ai_text,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

-- Change queue: triggers on photos / photo_tags / faces / photo_location / ai_descriptions insert photo ids here;
-- the indexer worker drains it (batch, debounced 500 ms) and rebuilds those FTS rows.
CREATE TABLE fts_dirty (photo_id INTEGER PRIMARY KEY) STRICT;
```

Rationale: FTS rows aggregate data from 6 tables. Rebuilding a row from a dirty queue is simpler and cheaper than maintaining FTS via per-table triggers that must reconstruct concatenated columns, and it keeps user write transactions short. FTS is **eventually consistent** (≤ 1 s lag), which is acceptable for search.

## 6. Schema — vectors.sqlite

Canonical embeddings are stored as raw little-endian `float32` BLOBs keyed by catalog IDs. The KNN/ANN index (usearch, TECHNICAL_DECISIONS ADR-005) is a **derived** file under `cache/index/` that can be rebuilt from these rows at any time; the canonical tables do not depend on the index technology.

```sql
CREATE TABLE face_embeddings (
  face_id     INTEGER PRIMARY KEY,     -- = catalog faces.id (no cross-DB FK; GC job removes orphans)
  model_id    TEXT NOT NULL,
  dim         INTEGER NOT NULL,        -- 512 for ArcFace-family
  vec         BLOB NOT NULL,           -- L2-normalised float32[dim]
  created_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_face_emb_model ON face_embeddings(model_id);

CREATE TABLE image_embeddings (
  photo_id    INTEGER NOT NULL,
  model_id    TEXT NOT NULL,
  dim         INTEGER NOT NULL,
  vec         BLOB NOT NULL,           -- L2-normalised float32[dim]
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (model_id, photo_id)
) STRICT, WITHOUT ROWID;

-- Person prototypes: per-person centroid + up to K medoids, recomputed on assignment changes.
-- Recognition of new faces compares against these (≤ a few thousand rows), not all faces.
CREATE TABLE person_prototypes (
  person_id   INTEGER NOT NULL,
  model_id    TEXT NOT NULL,
  idx         INTEGER NOT NULL,        -- 0 = centroid, 1..K = medoids
  vec         BLOB NOT NULL,
  support     INTEGER NOT NULL,        -- number of faces represented
  PRIMARY KEY (model_id, person_id, idx)
) STRICT, WITHOUT ROWID;

-- Text embeddings of the zero-shot tag vocabulary (AI-04), cached per model and vocabulary version.
CREATE TABLE label_embeddings (
  model_id      TEXT NOT NULL,
  vocab_version TEXT NOT NULL,
  idx           INTEGER NOT NULL,
  label         TEXT NOT NULL,
  vec           BLOB NOT NULL,
  PRIMARY KEY (model_id, vocab_version, idx)
) STRICT, WITHOUT ROWID;
```

Sizing: 512-d float32 = 2 KiB/vector. 1 M faces ≈ 2 GiB raw; 500 k image embeddings (512-d) ≈ 1 GiB; 768-d ≈ 1.5 GiB. Search indexes keep an **int8-quantised** copy (4× smaller) for candidate generation with float32 re-ranking of the top-k — see AI_ARCHITECTURE §5.

## 7. Schema — thumbs.sqlite and geonames.sqlite

```sql
-- thumbs.sqlite: blobs ≤ ~40 KB are faster to read from SQLite than as individual files
-- (https://www.sqlite.org/fasterthanfs.html); large previews stay on the filesystem.
CREATE TABLE thumbnails (
  photo_id    INTEGER NOT NULL,
  tier        INTEGER NOT NULL,        -- 160 | 320  (long edge px; 2× for HiDPI tiles)
  version     INTEGER NOT NULL,        -- bump to invalidate (orientation fix, decoder change)
  fingerprint BLOB NOT NULL,           -- files.quick_hash used to render; mismatch => stale
  mime        TEXT NOT NULL,           -- 'image/webp' | 'image/jpeg'
  width INTEGER NOT NULL, height INTEGER NOT NULL,
  data        BLOB NOT NULL,
  last_access INTEGER NOT NULL,        -- coarse (updated at most daily) for LRU eviction
  PRIMARY KEY (photo_id, tier)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_thumbs_lru ON thumbnails(last_access);
-- preview files (2048 px) tracked in the same DB for LRU:
CREATE TABLE previews (
  photo_id INTEGER PRIMARY KEY, version INTEGER NOT NULL, fingerprint BLOB NOT NULL,
  path TEXT NOT NULL, bytes INTEGER NOT NULL, last_access INTEGER NOT NULL
) STRICT;
```

`geonames.sqlite` (read-only, built at release time from GeoNames `cities1000` + `admin1CodesASCII` + `countryInfo`, see AI/TECHNICAL docs for license/attribution):

```sql
CREATE TABLE places (geoname_id INTEGER PRIMARY KEY, name TEXT, ascii_name TEXT, lat REAL, lon REAL,
                     country_cc TEXT, admin1_code TEXT, population INTEGER, feature_code TEXT) STRICT;
CREATE VIRTUAL TABLE places_rtree USING rtree(geoname_id, min_lat, max_lat, min_lon, max_lon);
CREATE TABLE admin1 (code TEXT PRIMARY KEY, name TEXT) STRICT;      -- 'IT.09' → 'Lombardy'
CREATE TABLE countries (cc TEXT PRIMARY KEY, name TEXT, continent TEXT) STRICT;
CREATE VIRTUAL TABLE places_fts USING fts5(name, ascii_name, alt_names, content='places', content_rowid='geoname_id');
```

Reverse geocoding = R*Tree bbox query around the point (expanding radius 10 → 50 → 200 km), then haversine-nearest with a population-weighted tie-break, in a worker.

## 8. Query patterns and index strategy

### 8.1 Grid paging (never `OFFSET` on large sets)
Keyset pagination over the active sort key:

```sql
SELECT p.id, p.width, p.height, p.rating, p.color_label, p.flag, p.favorite, p.media_type, p.dominant_rgb
FROM photos p
WHERE p.hidden = 0 AND (p.taken_local, p.id) < (:cursor_taken, :cursor_id)
ORDER BY p.taken_local DESC, p.id DESC
LIMIT 300;
```

The virtualized grid needs random access (scrollbar drag to row 40,000). Strategy: the main process materialises the **ordered ID list** for the current query once into a compact `Int32Array`/`Float64Array` (100k IDs = 400 KB), keyed by query hash, and the renderer requests tile *windows* by index range. Tile details are fetched per window by `WHERE id IN (…)`. The ID list is invalidated on relevant writes. This bounds renderer memory and makes scroll-to-anywhere O(1).

### 8.2 Filters
| Filter | Index used |
|---|---|
| Rating ≥ N, sort by date | `ix_photos_rating` (range scan) |
| Color label / flag / favorite | partial indexes |
| Tag incl. descendants | `tag_closure` → `ix_photo_tags_tag` |
| Folder (recursive) | `folders(root_id, rel_path)` with `rel_path >= :p || '/' AND rel_path < :p || '0'` prefix range → `files(folder_id)` |
| Person A AND B | `photo_people` PK `(person_id, photo_id)`: `INTERSECT` of two index range scans |
| Date range / year | `ix_photos_taken` |
| Camera / lens / ISO | `photo_metadata` indexes |
| Map bbox | `photo_geo` R*Tree |
| Text | `photos_fts MATCH` → rowids |

### 8.3 Smart album compilation
`rule_json` is a versioned AST (`{op:'and', rules:[{field:'rating', cmp:'>=', value:4}, …]}`) validated by zod and compiled to parameterised SQL by a whitelist-based compiler (field → SQL fragment + allowed operators). No user string is ever interpolated into SQL. Compiler output is cached by rule hash; `EXPLAIN QUERY PLAN` for each field type is asserted in tests (no full scans for indexed fields on 500k rows).

### 8.4 Count maintenance
`tags.photo_count`, `people.photo_count/face_count`, `folders.photo_count` are maintained by triggers (cheap increments) and verified/rebuilt by a periodic maintenance task, so sidebar counts never require `COUNT(*)` over large tables.

## 9. Data lifecycle

| Event | Effect |
|---|---|
| File discovered | `files` row (`present`), `photos` row, `processing_state` rows `pending` for metadata/thumb/phash/faces/embed (faces/embed only if enabled). |
| File modified (size/mtime/quick_hash changed) | Bump stale `processing_state.input_fingerprint` → re-run metadata/thumb/phash/faces/embed. User state kept. Faces re-detected: new face boxes matched to old by IoU ≥ 0.5 to carry over confirmed assignments. |
| File renamed/moved | Scanner sees delete+create; matcher pairs by `(size, xxh3 head/tail fingerprint)` against unseen files of this scan, files already `missing`, and files of other online roots → `files` row updated in place. Ambiguous matches (several identical candidates) stay new photos. No reprocessing. |
| Parent folder of an existing root added | Child root's `folders` are re-pointed into the new parent root (photo ids, ratings, tags, faces, albums kept) and the child `roots` row is deleted. Catalogs that earlier versions left with `status = 'removed'` child roots are merged at startup; `'removed'` is kept in the CHECK constraint only for that repair. |
| File deleted externally | `files.status = 'missing'`, `missing_since` set. Photo stays (with thumbnail) in "Missing files" collection. Never auto-purged. |
| User purges missing | Hard delete `photos` (all missing, or the selected ones) → cascades to tags/faces/albums; thumbnails deleted, vectors GC'd asynchronously. |
| Root offline | `roots.status = 'offline'`; no file rows changed; watcher detached; reachability checked every 30 s — when it is back the root is rescanned and re-watched. Roots that cannot be watched are rescanned every 5 min. |
| Recently viewed | `photos.last_viewed_at` kept for the newest 500 viewed photos only; older values are cleared on each view (migration 0012 pruned existing catalogs). |
| Root relocated | User picks new path or volume UUID auto-matches → `roots.current_path` updated; verification scan samples 1% of files by quick_hash before accepting. |
| Model changed (face/embedding) | New `processing_state.version`; old embeddings retained until new pass completes (search keeps working), then dropped. Confirmed person assignments survive (assignments are on `faces`, re-embedding keeps face rows). |
| "Delete all face data" | `DELETE FROM faces; DELETE FROM people; DELETE FROM face_clusters;` + `vec.face_embeddings`, `vec.person_prototypes`, face crop cache; then `VACUUM` both DBs and checkpoint WAL (`wal_checkpoint(TRUNCATE)`) so deleted biometric data does not linger in free pages/WAL. `secure_delete` is enabled for these statements. |
| Photo moved to the Trash | `trash_items.snapshot` keeps rating, label, flag, favorite, hidden, title, caption, creator, copyright, a user-set capture time, accepted/rejected tags, albums, custom labels and event details; Put Back re-applies them to the re-registered photo (tags by id/path, albums by uuid, labels by name). |

## 10. Migrations

- **Mechanism:** ordered, immutable migration files `migrations/NNNN_description.sql` (plus optional `NNNN_description.ts` for data transforms), embedded in the app bundle. Current version tracked in `PRAGMA user_version` **and** a `schema_migrations(version, name, checksum, applied_at)` table (checksum detects edited migrations in dev).
- **Baseline (2026-12-01):** `migrations/` holds one `NNNN_init.sql` with the complete schema (currently `0021_init.sql`), so a new catalog is created in a single step; later changes are added after it (`0022_*.sql` …). The step-by-step history it replaces lives in `migrations/legacy/` and runs only for catalogs created before the baseline (from their `user_version` up to it). `tests/migrations.test.ts` checks that the init and the history produce the same schema and seed rows, and that a catalog at every earlier version upgrades to it.
- **Execution:** at startup in the main process before any window queries: (1) if pending migrations exist, `VACUUM INTO backups/catalog-pre-<version>.sqlite`; (2) run each migration in its own `BEGIN IMMEDIATE` transaction with `foreign_keys=OFF` during table rebuilds, `PRAGMA foreign_key_check` before commit; (3) bump `user_version`.
- **Rules:** additive changes preferred; column drops/renames use SQLite's 12-step table rebuild; never rewrite user data destructively; every migration has a test applying it to a fixture catalog from the previous release (see TESTING_STRATEGY §4).
- **Downgrade:** not supported in place. A newer catalog opened by an older app is refused with a message offering the pre-migration backup.
- **Derived DBs:** `vectors.sqlite`, `thumbs.sqlite` carry their own `user_version`; on mismatch they are migrated if cheap, otherwise **dropped and rebuilt** (they are derived data) after user confirmation for vectors (costly).
- **Integrity:** `PRAGMA quick_check` at startup (bounded time), full `integrity_check` weekly when idle; `PRAGMA optimize` on close and every few hours.

## 11. Capacity estimates (500k photos, 300k faces)

| Store | Estimate |
|---|---|
| catalog.sqlite (rows + indexes + FTS) | ~0.8–1.5 GB (dominated by `metadata_raw` ≈ 1.5 KB compressed/photo) |
| vectors.sqlite (300k faces × 2 KB + 500k images × 2–3 KB) | ~1.6–2.2 GB |
| thumbs.sqlite (500k × (160 ≈ 8 KB + 320 ≈ 22 KB)) | ~15 GB if all tiers kept; default cap 8 GB LRU (160 px tier always kept ≈ 4 GB) |
| previews | user-capped (default 5 GB LRU) |

All estimates are `[INFERENCE]` from typical encoded sizes; Phase 8 benchmarks will replace them with measured values.
