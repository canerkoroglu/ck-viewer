-- 0013_people_merge: dismissed merge suggestions and manually merged unknown-face groups.

-- "Not the same person": a dismissed merge suggestion between two people (a < b), never suggested again.
CREATE TABLE person_not_same (
  a          INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  b          INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b),
  CHECK (a < b)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_person_not_same_b ON person_not_same(b);

-- Groups merged by the user: batch re-clustering leaves their members alone (new faces can still join them).
ALTER TABLE face_clusters ADD COLUMN locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1));
