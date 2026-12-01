-- 0002_faces: face pipeline state (two-stage SFace → AuraFace indexing, imported XMP regions, recognition bookkeeping).

-- Imported regions (source = 'xmp_mwg') keep the alternative interpretation of the region: the box as if the writer
-- had measured it on the stored (un-rotated) pixels, transformed to display space. JSON [x, y, w, h], NULL when the
-- photo is not rotated or the face came from the detector / a manual box.
ALTER TABLE faces ADD COLUMN alt_box TEXT;

-- Small key/value state for the face pipeline (active embedder, refinement counters, encryption conversion).
CREATE TABLE face_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE INDEX ix_faces_assignment ON faces(assignment, person_id);
CREATE INDEX ix_faces_open       ON faces(photo_id) WHERE assignment IN ('none','suggested','auto');
CREATE INDEX ix_faces_embedder   ON faces(embedder_id);
CREATE INDEX ix_rejections_person ON face_rejections(person_id);
