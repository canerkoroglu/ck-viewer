-- 0021_rotation: Photo › Rotate. Clockwise quarter turns kept in the catalog on top of the file's own EXIF
-- orientation (originals are never modified). `rotated_at` marks photos rotated in CK or adopted from a sidecar's
-- tiff:Orientation, so XMP sync writes the combined orientation (also when it is turned back to 0).
ALTER TABLE photos ADD COLUMN rotation INTEGER NOT NULL DEFAULT 0 CHECK (rotation IN (0, 90, 180, 270));
ALTER TABLE photos ADD COLUMN rotated_at INTEGER;
-- Until now a sidecar's tiff:Orientation overwrote photos.orientation (which must be the file's own tag, the one the
-- decoders apply). Re-read metadata of photos with a sidecar once: their orientation is corrected and a sidecar
-- rotation (e.g. made in Lightroom) is adopted as the turn.
UPDATE processing_state SET status = 'pending', attempts = 0, last_error = NULL
WHERE task = 'metadata' AND photo_id IN (SELECT photo_id FROM files WHERE role = 'sidecar_xmp' AND status = 'present' AND photo_id IS NOT NULL);
