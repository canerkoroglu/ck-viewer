-- AI summaries of collections (LLM-05 "Summarize this collection"): one current summary per album, smart album or
-- event, written from aggregated metadata (and optionally a few thumbnails). Scope is 'album:<id>', 'smart:<id>' or
-- 'event:<id>'; rows of deleted collections are removed by the triggers below.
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

CREATE TRIGGER trg_collection_summaries_album AFTER DELETE ON albums BEGIN
  DELETE FROM collection_summaries WHERE scope = 'album:' || OLD.id;
END;
CREATE TRIGGER trg_collection_summaries_smart AFTER DELETE ON collections BEGIN
  DELETE FROM collection_summaries WHERE scope = 'smart:' || OLD.id;
END;
CREATE TRIGGER trg_collection_summaries_event AFTER DELETE ON events BEGIN
  DELETE FROM collection_summaries WHERE scope = 'event:' || OLD.id;
END;
