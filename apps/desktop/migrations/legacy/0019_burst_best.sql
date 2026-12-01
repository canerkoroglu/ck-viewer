-- 0019_burst_best: suggested best shot per burst (core/stacks/best.ts documents the score).

-- Raw per-photo measurements of the `shot_signals` task (burst members only), taken on the shared ≤ 1280 px analysis
-- image by the media process: Laplacian variance of the central region and of the sharpest tiles, gradient anisotropy
-- (motion-blur hint, 0–1), and — when the ck-imageio helper is available — Vision faces as JSON
-- [{x, y, w, h, quality, leftEye, rightEye, sharpness}] (box normalised, top-left origin; quality = faceCaptureQuality
-- 0–1; eyes = eye-contour height/width ratio; sharpness = Laplacian variance of the face box). faces NULL = Vision
-- not available (dropped from the score), '[]' = no face found.
CREATE TABLE photo_shot_signals (
  photo_id    INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  center      REAL,
  peak        REAL,
  motion      REAL,
  faces       TEXT,
  measured_at INTEGER NOT NULL
) STRICT;

-- Score of each burst member relative to the other frames of its burst (0–1), its components as JSON
-- ({sharpness, faceQuality, eyesOpen, exposure, steadiness}, each 0–1, absent when not measured), and for the
-- suggested best frame (is_best = 1, both files of a RAW+JPEG frame) the reasons shown in its tooltip (JSON array).
CREATE TABLE burst_scores (
  photo_id   INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  stack_id   INTEGER NOT NULL REFERENCES stacks(id) ON DELETE CASCADE,
  score      REAL NOT NULL,
  components TEXT NOT NULL,
  is_best    INTEGER NOT NULL DEFAULT 0 CHECK (is_best IN (0,1)),
  reasons    TEXT,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_burst_scores_stack ON burst_scores(stack_id);

-- Suggested best photo of a burst (the cover file of its best frame); NULL for other stacks / not scored yet.
ALTER TABLE stacks ADD COLUMN best_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
