-- 0017_event_details: performances / events shown in a photo ("Shows": concerts, plays, festivals, matches, talks).
-- Name, cast, venue, city and country are written to XMP (Iptc4xmpExt:Event, Iptc4xmpExt:PersonInImage,
-- Iptc4xmpCore:Location, photoshop:City / Country, Iptc4xmpCore:CountryCode) through the three-way merge; type and date
-- are catalog-only. These are the "shown location" texts; the reverse-geocoded place (photo_location) is separate.
-- *_fold columns hold the Turkish-aware, diacritics-insensitive search key (shared/event-details.ts foldText).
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
CREATE INDEX ix_event_details_name ON photo_event_details(name_fold, event_date) WHERE name_fold IS NOT NULL;
CREATE INDEX ix_event_details_venue ON photo_event_details(venue_fold) WHERE venue_fold IS NOT NULL;
CREATE INDEX ix_event_details_city ON photo_event_details(city_fold) WHERE city_fold IS NOT NULL;
CREATE INDEX ix_event_details_date ON photo_event_details(event_date) WHERE event_date IS NOT NULL;

-- Performers / cast / speakers in billing order. A details row exists whenever a photo has any event field.
CREATE TABLE photo_event_cast (
  photo_id  INTEGER NOT NULL REFERENCES photo_event_details(photo_id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  name      TEXT NOT NULL,
  name_fold TEXT NOT NULL,
  PRIMARY KEY (photo_id, position)
) STRICT, WITHOUT ROWID;
CREATE INDEX ix_event_cast_name ON photo_event_cast(name_fold, photo_id);

-- Free-text search covers event name, cast, venue, city and country (core/features/shows.ts FTS contributor).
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

-- The new owned XMP fields can conflict (META-06): rebuild xmp_conflicts with the wider field list.
-- No foreign key references xmp_conflicts, so the rebuild is safe.
CREATE TABLE xmp_conflicts_new (
  photo_id    INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  field       TEXT NOT NULL CHECK (field IN ('rating','label','title','caption','creator','copyright','keywords',
                                             'event_name','event_cast','event_venue','event_city','event_country')),
  ck_val      TEXT,
  file_val    TEXT,
  detected_at INTEGER NOT NULL,
  PRIMARY KEY (photo_id, field)
) STRICT, WITHOUT ROWID;
INSERT INTO xmp_conflicts_new(photo_id, field, ck_val, file_val, detected_at) SELECT photo_id, field, ck_val, file_val, detected_at FROM xmp_conflicts;
DROP TABLE xmp_conflicts;
ALTER TABLE xmp_conflicts_new RENAME TO xmp_conflicts;
