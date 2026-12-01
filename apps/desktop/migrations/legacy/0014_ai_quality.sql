-- 0014_ai_quality: AI provenance (AI-08), exposure quality (AI-03), on-device zero-shot labels (AI-04).

-- Exposure severity 0–1 from the luminance histogram of the analysis image (shared/exposure.ts):
-- under = shadow clipping weighted by overall darkness, over = highlight clipping weighted by brightness.
-- NULL = not measured yet (photos rendered before this migration until the `exposure` backfill task reaches them).
ALTER TABLE photos ADD COLUMN exposure_under REAL;
ALTER TABLE photos ADD COLUMN exposure_over REAL;

-- Model version next to every model id. For cloud/local LLM providers this is the model the provider reports
-- having answered with (NULL when its response names none); for catalog models it is ai_models.version
-- (+ the zero-shot vocabulary version for ai_local tag suggestions and ai_labels).
ALTER TABLE photo_tags ADD COLUMN model_version TEXT;
ALTER TABLE ai_labels ADD COLUMN model_version TEXT;
ALTER TABLE ai_labels ADD COLUMN created_at INTEGER;
ALTER TABLE ai_descriptions ADD COLUMN model_version TEXT;
-- 0–1 when the producing model reports a confidence. NULL means the provider/model gives none (every current LLM
-- provider): it is never invented.
ALTER TABLE ai_descriptions ADD COLUMN confidence REAL CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1);

-- Faces are produced on-device only (the AI process never touches the network). The versions of the detector and
-- embedder are stamped from ai_models (kept in sync with the model catalog by core/models.ts) whenever the ids change.
ALTER TABLE faces ADD COLUMN detector_version TEXT;
ALTER TABLE faces ADD COLUMN embedder_version TEXT;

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
