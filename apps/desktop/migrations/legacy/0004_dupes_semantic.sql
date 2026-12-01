-- 0004_dupes_semantic: duplicate-group resolution state (AI-02). Groups keep their id across rescans while
-- membership is unchanged; a user-chosen keeper sticks (keeper_manual); groups marked "Not duplicates"
-- (resolved = 1) are kept so rescans never re-propose the same set or a subset of it.

ALTER TABLE duplicate_groups ADD COLUMN keeper_manual INTEGER NOT NULL DEFAULT 0 CHECK (keeper_manual IN (0,1));
ALTER TABLE duplicate_groups ADD COLUMN resolved_at INTEGER;
CREATE INDEX ix_dup_groups_open ON duplicate_groups(resolved, kind, member_count);
