-- META-04: creator / copyright become user-editable catalog fields (written to XMP dc:creator / dc:rights). They are
-- imported from the file like title/caption while the photo has no user edits; existing values are backfilled.
ALTER TABLE photos ADD COLUMN creator TEXT;
ALTER TABLE photos ADD COLUMN copyright TEXT;
UPDATE photos SET
  creator = (SELECT m.creator FROM photo_metadata m WHERE m.photo_id = photos.id),
  copyright = (SELECT m.copyright FROM photo_metadata m WHERE m.photo_id = photos.id);

-- META-02 / META-06: three-way merge state per photo for the sidecar's owned fields. JSON objects keyed by field
-- (rating, label, title, caption, creator, copyright, keywords) with normalised values.
CREATE TABLE xmp_state (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  file_base   TEXT,               -- sidecar values when catalog and sidecar were last reconciled (NULL = unknown)
  cat_base    TEXT,               -- catalog values at that moment
  embedded    TEXT,               -- embedded (in-file) values at the last metadata read
  sidecar     TEXT,               -- sidecar values at the last metadata read (NULL = no sidecar)
  regions     INTEGER NOT NULL DEFAULT 0,  -- FACE-14: CK wrote RegionInfo into the sidecar
  updated_at  INTEGER NOT NULL
) STRICT;

-- Fields changed both by another app (in the sidecar) and in CK since the last reconcile: never overwritten until the
-- user picks Keep CK value / Use file value / Merge.
CREATE TABLE xmp_conflicts (
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  field       TEXT NOT NULL CHECK (field IN ('rating','label','title','caption','creator','copyright','keywords')),
  ck_val      TEXT,
  file_val    TEXT,
  detected_at INTEGER NOT NULL,
  PRIMARY KEY (photo_id, field)
) STRICT, WITHOUT ROWID;

-- RATE-05: user-defined labels (catalog only, never written to files). The tables exist since 0001; labels are
-- unique case-insensitively (name_fold) and filtered by label.
ALTER TABLE custom_labels ADD COLUMN name_fold TEXT NOT NULL DEFAULT '';
UPDATE custom_labels SET name_fold = lower(trim(name)) || CASE WHEN id IN
  (SELECT b.id FROM custom_labels a JOIN custom_labels b ON lower(trim(a.name)) = lower(trim(b.name)) AND a.id < b.id) THEN ' #' || id ELSE '' END;
CREATE UNIQUE INDEX ux_custom_labels_fold ON custom_labels(name_fold);
CREATE INDEX ix_pcl_label ON photo_custom_labels(label_id, photo_id);
