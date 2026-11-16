-- BRW-11: Recently Viewed keeps only the last 500 viewed photos (photo.markViewed prunes from now on).
UPDATE photos SET last_viewed_at = NULL
WHERE id IN (SELECT id FROM photos WHERE last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC, id DESC LIMIT -1 OFFSET 500);

-- GEO-01: GPS image direction (photo_metadata.gps_dir, degrees 0–360) is a searchable rule field.
CREATE INDEX IF NOT EXISTS ix_meta_gps_dir ON photo_metadata(gps_dir) WHERE gps_dir IS NOT NULL;
