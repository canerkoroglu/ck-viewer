-- 0020_portable_roots: library folders that follow a movable catalog (multiple / portable catalogs).
-- `roots.volume_id` + `roots.vol_rel_path` (0001, unused until now) record the disk a library folder is on (volume
-- UUID) and its path on that disk, so the folder is found again when the disk mounts at another path or on another
-- Mac. `catalog_rel_path` is the folder's path relative to the catalog folder when both are on the same disk and the
-- catalog is a movable `.ckcatalog` (e.g. `../Photos`), which also survives a copy of the whole disk to a new one.
-- Resolution order and verification: core/roots.ts.
ALTER TABLE roots ADD COLUMN catalog_rel_path TEXT;
CREATE INDEX ix_roots_volume ON roots(volume_id) WHERE volume_id IS NOT NULL;
