-- 0022_landmarks: reverse geocoding names the district (admin2) and, when the photo was taken at one, the landmark
-- (historic site, museum, park, mountain, lake, beach …) from geonames.sqlite schema 2.
ALTER TABLE photo_location ADD COLUMN admin2 TEXT;
ALTER TABLE photo_location ADD COLUMN landmark TEXT;
ALTER TABLE photo_location ADD COLUMN landmark_id INTEGER;

-- Search text includes them: re-index when they change.
DROP TRIGGER trg_fts_loc;
CREATE TRIGGER trg_fts_loc AFTER UPDATE OF city, admin1, country_cc, admin2, landmark ON photo_location
BEGIN INSERT OR IGNORE INTO fts_dirty(photo_id) VALUES (NEW.photo_id); END;

-- Geocode every located photo once more (local and fast) to fill the new fields.
UPDATE photo_location SET geocoded = 0 WHERE geocoded = 1;
