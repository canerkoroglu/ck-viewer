-- Geo & events (slice: map, places, geocoding, automatic events/trips).

-- Automatic title kept separately so user renames survive recomputes and can be reset.
ALTER TABLE events ADD COLUMN auto_title TEXT;
-- Distinct calendar days covered (4 am day boundary).
ALTER TABLE events ADD COLUMN day_count INTEGER NOT NULL DEFAULT 1;
CREATE INDEX ix_events_kind ON events(kind, start_local);

-- Event titles/places feed the FTS `places` column (fts.ts BUILD_SQL).
CREATE TRIGGER trg_fts_photo_event AFTER UPDATE OF event_id ON photos
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.id); END;
CREATE TRIGGER trg_fts_event_title AFTER UPDATE OF title, place_name ON events
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) SELECT id FROM photos WHERE event_id = NEW.id; END;
